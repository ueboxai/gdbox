# GDBox 云端工作台

## 工作台服务器

设计见 [docs/云端工作台设计-2026-12-08.md](../../docs/云端工作台设计-2026-12-08.md)。本节是第 1 步已完成的部分；下文「本机部署」各节是旧原型，按设计稿第 13 节逐步移除。

三个常驻进程，共用状态目录里的 `server.sqlite3`，只用 Python 3.10+ 标准库：

```sh
python apps/cloud-bot/server.py --state DIR api --host 127.0.0.1 --port 18660
python apps/cloud-bot/server.py --state DIR proxy --port 18661
python apps/cloud-bot/server.py --state DIR scheduler --server-url http://127.0.0.1:18660 --model-url http://127.0.0.1:18661/v1
```

- `api`：设备和 runner 的 HTTP 接口。对外时放在反向代理后面做 HTTPS。
- `proxy`：唯一持有模型密钥的进程，读 `DIR/models.json`（格式见 `model_proxy.py` 文件头）。只给 runner 用，不要对外暴露。
- `scheduler`：唯一启动 runner 的进程，读 `DIR/runner.json`（格式见 `scheduler.py` 文件头）。

添加用户：`python apps/cloud-bot/server.py --state DIR add-user 名字`，输出一次性邀请码，GDBox 用它登录。

### 设备接口 `/v1`

`Authorization: Bearer <设备令牌>`。别的账号的工作台一律按不存在（404）处理。

| 接口 | 作用 |
|---|---|
| `POST /v1/login {invite,name}` | 邀请码换设备令牌（邀请码只能用一次） |
| `POST /v1/pairings` → `POST /v1/pair {code,name}` | 已登录设备出一个 5 分钟有效的一次性配对码，手机拿它换自己的令牌 |
| `GET /v1/devices`、`DELETE /v1/devices/{id}` | 设备列表、吊销；吊销后该设备正在等待的长轮询立刻返回 401 |
| `GET/POST /v1/workstations`、`GET/PATCH/DELETE /v1/workstations/{id}` | 工作台；`permission` 取 `ask` / `auto-edit` / `yolo`，与桌面版审批档位相同 |
| `POST /v1/workstations/{id}/messages {request,text,steer}` | 发消息。`request` 是客户端生成并保存的 UUID，重发不会产生第二个任务；`steer: true` 是插话 |
| `GET /v1/workstations/{id}/tasks?before=&limit=` | 任务记录，分页 |
| `POST /v1/tasks/{id}/stop` | 未开始的直接取消；执行中的进入 `stopping`，runner 确认后才变成 `stopped` |
| `GET /v1/approvals`、`POST /v1/approvals/{id} {verdict}` | 待批准列表、回应（`approve` / `always` / `reject`），先到先得 |
| `GET /v1/events?after=&workstation=&wait=` | 事件，按游标补读；`wait` 最多 25 秒长轮询 |

### runner 接口 `/runner`

`Authorization: Bearer <runner 令牌>`，由 scheduler 通过环境变量 `GDBOX_RUNNER_TOKEN` 交给 runner，同时给 `GDBOX_SERVER_URL`、`GDBOX_MODEL_URL`、`GDBOX_WORKSTATION`。收到 401 说明令牌已被换掉，runner 必须立即停止一切动作并退出。

| 接口 | 作用 |
|---|---|
| `POST /runner/claim?wait=` | 领下一个任务：`{id,text,permission,resumed,checkpoint}`；`resumed` 为真时从 `checkpoint` 接着做 |
| `GET /runner/tasks/{id}/control?wait=` | 要不要停、有没有插话 |
| `POST /runner/tasks/{id}/steers/{steerId}` | 接下插话；没接的插话会在本任务结束后作为下一个任务执行 |
| `POST /runner/tasks/{id}/progress {data}` | 进度事件 |
| `PUT /runner/tasks/{id}/checkpoint {data}` | 保存检查点 |
| `POST /runner/tasks/{id}/approvals {tool,summary,detail,allowAlways,ttl}` → `GET /runner/approvals/{id}?wait=` | 请求批准并等结果；超时为 `expired`，按拒绝处理 |
| `POST /runner/tasks/{id}/finish {status,reply,kept,external}` | 结束：`done` / `failed` / `stopped`，列出保留的提交和已发生的外部动作 |

模型请求发给 `GDBOX_MODEL_URL`（OpenAI 兼容），同样带 runner 令牌。

### 项目仓库 `/git/<工作台>.git`

每个工作台一个裸仓库（`DIR/repos/`），走 Git 的 smart HTTP，认证用 `Authorization: Bearer`（设备令牌或这个工作台的 runner 令牌）。`main` 归用户，`workstation` 归工作台；runner 只在项目没有本地副本时能快进 `main`。不允许强推和删分支。`PATCH /v1/workstations/{id} {localCopy: true}` 标记已有本地副本（只能打开，不能撤回）。

runner.json 的命令和环境变量里可以写 `{workstation}`，调度器替换成工作台编号，给每个工作台各自的数据目录和项目目录；仓库地址由调度器通过 `GDBOX_REPO_URL` 给。

### runner：隐藏运行的 GDBox

runner 就是 GDBox 本体。环境里同时有 `GDBOX_RUNNER_TOKEN`、`GDBOX_SERVER_URL`、`GDBOX_MODEL_URL` 时，GDBox 隐藏启动，只替服务器干活（`src/main/remote/workstationRunner.ts`）：

- 把模型代理配成服务商「工作台服务器」，对话和 agent 角色都绑上去；密钥按环境变量引用，不落盘。`GDBOX_MODEL` 可指定用哪个模型，不填用代理列出的第一个。
- 一个工作台一条对话。任务通过和手机远程控制相同的渲染层命令发进对话，所以工具、技能、审批档位、运行中插话都和桌面版一样。
- 批准推到服务器，等多久由服务器定；服务器判过期就回拒绝。agent 反问（ask_user）服务器还不支持，runner 回「你自己定」并把问题作为进度报上去，参考板工具在 runner 里不提供。
- 空闲 `GDBOX_RUNNER_IDLE_SECONDS`（默认 600）秒后退出，调度器有新任务再拉起来。

runner.json 里还要给：`GDBOX_USER_DATA_DIR`（这个工作台自己的数据目录；不给会用本机 GDBox 的目录，撞上单实例锁直接退出）和 `GDBOX_PROJECT_DIR`（项目目录，可选）。Linux 上 Electron 需要显示环境，在容器里用 `xvfb-run` 包一层。

验证：

```sh
python -B -m unittest discover -s apps/cloud-bot -p test_workstation_server.py -v
pnpm exec vitest run src/main/remote/workstationRunner.test.ts
python -B apps/cloud-bot/e2e_runner.py   # 端到端：服务器 + 隐藏 GDBox + 假模型，首次会构建到 .local/runner-e2e
```

---

## 本机部署（旧原型，将移除）

### Windows 一键安装和手机联动

双击 `GDBox-Bot-Setup-x64.exe`。首次安装需要 Docker Desktop 使用 Linux 容器；安装器能启动已有 Docker，缺少 Docker 时会征求同意并打开官方安装流程。首次启用 Windows 虚拟化可能需要重启，重启后重新打开安装包即可。安装包内置 Python、Node、工作台镜像、网页构建镜像和 Windows GDBox。已安装 GDBox 的电脑可选择安装配套版以启用手机工作台会话。安装完成可从桌面或开始菜单打开「GDBox Bot 工作台」。

在 GDBox 新对话中说「列出我的 Bot 工作台，然后让第一个工作台检查工程」。工作台通过本机 MCP 注册，只读查询与提交任务沿用 GDBox 的权限设置。该对话使用 GDBox 中已配置的模型；安装版工作台和 ReBox 工作台会话默认使用电脑 GDBox 中已连接的 Box Plan。打开 GDBox 后即可发送自然语言任务。预设命令（如 `/检查`）可直接在 Bot 页面执行。

在 GDBox 打开「设置 → 远程访问」。手机与电脑接入同一局域网，在电脑选择可操作权限，用 ReBox 扫描配对码。会话列表中的「工作台 · 项目 A」直接收发 Bot 任务，发送 /检查 或 /桌面截图 无需配置模型。已经配对过这台 GDBox 的手机刷新列表即可。外网连接沿用 GDBox 已有的中转配置。工作台管理服务只在本机回环端口 18650 监听。

从源码重新打包需要仓库锁定的依赖、64 位 Windows CPython、Node、Unicode NSIS 和已构建的 Windows GDBox 安装包。先准备 `gdbox-cloud-desktop:workstation`、`gdbox-cloud-worker:dev`、`gdbox-web-builder:4.6.1`，再执行 `python apps/cloud-bot/setup/build_windows.py --work BUILD_DIR --nsis MAKENSIS_EXE --gdbox-setup GDBOX_SETUP_EXE --output GDBox-Bot-Setup-x64.exe`。分发镜像使用按镜像 ID 命名的标签。Windows「已安装的应用」可卸载连接与启动器，保留工程数据及 Docker 镜像。

从 GDBox 仓库根目录执行，依赖 Python 3.10+ 及运行 Linux 容器的 Docker Engine，执行镜像为 linux/amd64。

```sh
docker build --platform linux/amd64 -t gdbox-cloud-worker:dev -f apps/cloud-bot/Dockerfile .
python -B apps/cloud-bot/local.py --state .local/cloud-bot-dev
```

启动器创建两个独立 Bot，再次打开会复用原来的访问令牌和项目。启动前可以设置 `GDBOX_MODEL_BASE_URL`、`GDBOX_MODEL` 及可选的 `GDBOX_MODEL_API_KEY`，协议为 Chat Completions。模型服务接收当前工程的文本文件和最近六轮对话。显式配置的自定义模型优先。默认模式下，每次新任务都通过本机 GDBox 调用当前 Box Plan 对话模型，套餐密钥保存在 GDBox。没有模型时，可以直接检查、修改示例标题、截图及导入导出。

在 Windows 上，追加 `--desktop-profile "%APPDATA%\GDBox"`（cmd）可向本地开发版的 GDBox 项目库注册「设置 → 远程访问」里的「Bot 工作台」入口。其他系统或自定义用户数据目录可直接传入该目录。启动页包含两个 Bot 的访问凭据，请由本机用户保管。

## 运行方式

GNOME 51 预览使用独立的 Debian sid 镜像。构建后，将本地服务的 `GDBOX_DESKTOP_IMAGE` 设为 `gdbox-cloud-desktop:gnome51`，新建的桌面就会使用 GNOME。已有容器继续使用创建时的镜像。

```sh
docker build -f apps/cloud-bot/desktop/Dockerfile.gnome -t gdbox-cloud-desktop:gnome51 apps/cloud-bot/desktop
```

GNOME 顶栏的 GDBox 菜单和“文件”侧栏可以打开该 Bot 的工程。可以先在对话中发送 `/检查` 初始化示例工程。

### GDBox 主程序工作台

在上述 GNOME 镜像和 Godot worker 镜像就绪后，从仓库根目录构建。需要 x86-64 Linux 容器。镜像从当前源码打包 GDBox 和 Linux 原生依赖，复用 worker 的 Godot 编辑器，并按 SHA-256 校验 Blender 5.3.0 官方 Linux 发行包。

```sh
docker build -f apps/cloud-bot/Dockerfile.workstation -t gdbox-cloud-desktop:workstation .
```

将本地服务的 `GDBOX_DESKTOP_IMAGE` 设为 `gdbox-cloud-desktop:workstation`。桌面登录后会启动 GDBox，顶栏 GDBox 菜单与应用栏都可打开三款程序。打开个人目录下的「Godot 工程」即可编辑工作台工程，桌面的 `/workspace/current` 和 Bot 都指向这份工程。

每台工作台的内存上限为 6 GiB。Electron 使用 Chromium 的用户命名空间沙箱，宿主使用基于 [Playwright Chromium seccomp 配置](https://github.com/microsoft/playwright/blob/v1.56.1/utils/docker/seccomp_profile.json) 调整的策略，在 x86-64 上允许 Chromium 创建用户命名空间，同时保留对挂载命名空间的限制。

进入 Bot 后，左侧显示可操作的 Linux 桌面，右侧可继续对话。「进入电脑桌面」会在独立窗口打开同一块屏幕。桌面带有 Firefox、文件管理器和终端。可在对话里说“安装并打开 Mousepad，然后截图”，也可以在该电脑的终端执行 `install-app mousepad`。安装使用 Debian 软件源，并回读包管理器和窗口状态。

每个 Bot 的桌面容器与私有网络独立，首次进入或收到桌面任务时启动。软件保存在容器的系统层，桌面文件和浏览器配置保存在独立的 home 卷。普通重启保留两者；删除桌面容器会丢失其系统层。重启后再次打开桌面会领取新的连接凭据。桌面仅映射到本机回环地址。

- 本地网页和 SQLite 任务队列随 Python 宿主进程常驻，仅监听 127.0.0.1。浏览器断开后任务继续。可用 `host.py --state <目录> serve --workers 2` 指定并行数。
- Godot 工程任务使用独立的临时非 root 容器，无网络、只读根文件系统。每个 Bot 有自己的工程目录和版本卷。后台检查读取桌面保存的源码，Web 构建以只读方式使用对应版本的快照。
- 修改先在工程副本中运行 Godot 导入、脚本加载和主场景测试。截图使用 Xvfb 和 Mesa 软件渲染。通过后原子切换当前工程，失败会保留原版。服务重启会重新领取已保存的任务；已发布的写操作按任务编号读取收据。
- ZIP 导入支持根目录及单层或多层包装目录中的一个 Godot 工程，单个压缩包上限 8 MiB。请先导出需要保留的旧工程。自然语言编辑面向小工程，文本上下文上限 100 个文件、160 KB，受所选模型的上下文长度进一步限制。
- 本版面向自有工程本机内测。任务历史、截图和 ZIP 保存在状态目录，项目位于 Docker 卷；备份或迁移时两部分都要保留。

## 验证

```sh
python -B -m unittest discover -s apps/cloud-bot -p test_integration.py -v
python -B -m unittest discover -s apps/cloud-bot -p test_source_history.py -v
python -B -m unittest discover -s apps/cloud-bot -p test_desktop.py -v
```

集成测试使用真实 Docker 与 Godot，覆盖两个 Bot 的隔离、截图、请求去重、失败回滚、重启恢复和 ZIP 往返。测试中的模型端点为固定响应，实际模型可通过网页另行验收。

## 一键发布网页试玩

在 Bot 页面点「发布试玩」会构建该 Bot 当前的 Godot 工程。从 0.4.1 起，桌面里的「Godot 工程」可直接保存。检查和发布读取已保存的工程，为每次结果附上源码版本号。个人目录中的其他工程可通过「Godot 工程操作 → 导入 ZIP」载入。当前支持 Godot 4.6.1 的单线程 Web/GDScript 工程，原生扩展和 C# 会返回具体文件名。服务从无网络、工程卷只读的构建容器取得网页文件，随后用全新的 Chromium 会话加载实际游戏。浏览器通过后才切换长期链接。版本记录中的链接固定指向对应构建，回滚会恢复长期链接的目标。已导出的游戏在玩家浏览器中运行。

在已有 Bot 构建镜像的主机上执行一次：

```sh
python apps/cloud-bot/build_web_image.py
```

首次下载官方模板包。已有匹配的单线程发行模板时，可加 `--template web_nothreads_release.zip`；两种路径都校验固定摘要。主机使用仓库锁定的 playwright-core 和已安装的 Chrome/Chromium；自定义浏览器路径使用 `GDBOX_CHROME_PATH`。

默认仅本机可玩，每个 Bot 使用独立的 `<bot-id>.localhost` 域名，试玩服务绑定回环地址，默认端口 18642。状态目录下的 `playtests` 保存历史发布物，随同 SQLite 一起备份。

### 发布到 uebox.ai

先在本机登录有权管理 uebox.ai 的 Cloudflare 账户，启用账户内的 R2。用同一个 Bot 状态目录部署：

```sh
npx wrangler@4.171.0 login
python apps/cloud-bot/deploy_playtests.py --state .local/cloud-bot-dev
```

部署命令创建或复用 gdbox-playtests 私有桶与同名 Worker。它为 play.uebox.ai、publish-play.uebox.ai 及当前每个 Bot 的 play-<bot-id>.uebox.ai 配置精确域名。添加新的 Bot 后重新运行该命令以注册域名。Worker 的发布密钥保存在主机的私有状态目录。Bot 工程、桌面和游戏网页均不需要云端凭据。回到 Bot 页面再点「发布试玩」，会先完成公网版本的浏览器验证，随后更新分享链接。根站与其他子域名不需要改动。首次域名生效前可继续使用本机版本。

连接公网托管后，首次发布前即可在「试玩访问设置」生成口令。上线后在「公网试玩 → 试玩访问设置」可生成、轮换内测口令或恢复公开。口令只显示一次；客户端打开固定版本链接也需要解锁，登录有效期为一天。更换口令后，旧凭据无法下载后续资源。已下载的游戏副本无法撤回。本机试玩仍限回环地址。

访问控制集成测试连接本地 Wrangler 的 GAMES 桶绑定。将 ZONE 设置为 uebox.ai、测试实例设置独立的 SESSION_SIGNING_KEY、R2 桶名为 gdbox-playtests，并将 GDBOX_TEST_R2_DIR 指向本地 Wrangler 的 --persist-to 目录，将 GDBOX_TEST_WORKER_PORT 设置为该实例的本地端口，然后执行 `python -B apps/cloud-bot/test_play_access.py`。测试使用随机项目编号。

### 桌面操作与单机容量

在「桌面键鼠操作」选择应用，可发送快捷键、粘贴中文，或从桌面截图选择点击位置。目标应用须在前台。粘贴会替换该桌面的剪贴板内容。任务回传操作后的截图，结果未确认的键鼠输入在服务恢复时不会自动重放。

启动服务前可设置 `GDBOX_MAX_ACTIVE_DESKTOPS` 为该主机允许同时运行的桌面数。达到上限时，已有桌面仍可连接，新桌面请求会收到容量提示。每个 GNOME 工作台有 2 vCPU 配额和 6 GiB 内存上限，新启动的工作台优先分配到使用次数最少的两个逻辑 CPU。可运行 `python -B apps/cloud-bot/test_desktop_controls.py` 检查并发准入和输入恢复行为。


从本机 GDBox 或 Windows 快捷方式打开「我的工作台」后，可新建、重命名工作台。手机刷新会话列表后会看到新的名称。直接打开本机服务地址时，可用「打开已安装的工作台」进入本机所有者目录。私有入口文件和访问令牌仅供当前操作系统用户使用。
打开项目只读取任务记录。点「连接桌面」或提交需要图形桌面的任务才会启动桌面。排队且尚未开始的任务支持撤回。一旦任务开始执行，工作台会保留其实际结果。提交遇到断网时，在同一标签页刷新并重发原消息会复用任务编号。

在「桌面管理」中可休眠当前桌面以释放内存。操作前先保存正在编辑的内容，重新连接会使用原来的容器和持久卷。重复安装时，安装器校验本机镜像 ID，已匹配的整套镜像会跳过解包。


### 0.4.1 共享工程与源码恢复

在工作台连接桌面并从应用列表打开 Godot，或打开「Godot 工程/project.godot」。从 0.4.0 升级后，已打开旧只读版本的编辑器需重新打开该工程。保存场景后，从 ReBox 0.3.1 的工作台会话点「检查工程」「发布试玩」。结果包含源码编号；发布回复还包含该次构建的固定链接。未配置公网发布时，链接仅在宿主电脑上可用。

「源码历史」列出最近 20 次记录；发送 `/撤销源码` 或 `/恢复源码 版本号` 可恢复已记录的版本。桌面编辑在检查、发布或其他读取源码的任务时记录，未保存的编辑器缓冲区不会被捕获。恢复后在 Godot 的外部变更提示中选择重新载入。

公网托管由运营方运行 `deploy_playtests.py --state 安装数据目录`，每个工作台独立发证。迁移共享 Worker 时，用 `--also-state` 纳入原先的安装，用 `--preserve-domain` 保留其他既有路由。凭据位于安装数据目录的 publishers 子目录；仅交付对应工作台的 .key。用 `--rotate 工作台UUID` 单独换证，或 `--revoke 工作台UUID` 撤销。旧的全局发布密钥不能用于上传、切换版本或管理试玩口令。
