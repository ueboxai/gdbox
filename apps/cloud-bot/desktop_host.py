"""Manage each bot's private, persistent Linux desktop on the local Docker host."""
import base64
import functools
import json
import os
import re
import subprocess
import threading
import time
import urllib.request
import uuid
from pathlib import Path
from urllib.parse import quote, urlsplit

IMAGE = os.environ.get("GDBOX_DESKTOP_IMAGE", "gdbox-cloud-desktop:dev")
BUILD = Path(__file__).resolve().parent / "desktop"
_admission = threading.Lock()
INPUT_ACTIONS = {"click", "key", "paste"}
_locks = [threading.Lock() for _ in range(32)]


def inspection_steps(message):
    """Pure observation requests need no planner and cannot replay earlier writes."""
    other = re.sub(r"请|帮我|给我|一下|一张|查看|检查|告诉我|列出|看看|这台|当前|正在|打开的|的|电脑|桌面|操作系统|系统|有哪些|是|什么|窗口|然后|和|并|再|截取|截图|截|画面|图|[\s，。？！、,?!]", "", message)
    if other:
        return None
    operations = []
    if "系统" in message:
        operations.append({"tool": "system"})
    if "窗口" in message:
        operations.append({"tool": "windows"})
    if "截" in message:
        operations.append({"tool": "screen"})
    return operations or None


def input_steps(message):
    pattern = r"(?:/(点击|按键|粘贴)\s+(\S+)\s+|在\s*(GDBox|Godot|Blender|文本编辑器)\s*(?:里|中)?\s*(点击|按键|按下|输入|粘贴)\s*)"
    match = re.match(pattern, message, re.I)
    if not match:
        return None
    verb = match[1] or match[4]
    kind = {"点击": "click", "按键": "key", "按下": "key", "输入": "paste", "粘贴": "paste"}[verb]
    app = (match[2] or match[3]).lower()
    if app not in {"gdbox", "godot", "blender", "文本编辑器"}:
        raise ValueError("请选择 GDBox、Godot、Blender 或文本编辑器")
    value = message[match.end():]
    if kind == "click":
        coords = re.fullmatch(r"\s*(\d{1,4})[ ,，]+(\d{1,4})\s*", value)
        if not coords:
            raise ValueError("点击需要桌面截图上的两个像素坐标，例如 /点击 GDBox 380 258")
        value = ",".join(coords.groups())
    elif kind == "key":
        options = {"ctrl+s","ctrl+f","ctrl+a","ctrl+z","ctrl+shift+z","ctrl+o","ctrl+n","ctrl+c","ctrl+v",
                   "Return","Tab","Escape","Up","Down","Left","Right","space","BackSpace","Delete","F3","F5"}
        lookup = {k.lower(): k for k in options} | {"enter":"Return", "esc":"Escape"}
        value = lookup.get(value.strip().lower(), "")
        if not value:
            raise ValueError("暂不支持该快捷键；可使用 Ctrl+S、Ctrl+F、Enter、Tab 或 Escape 等编辑按键")
    elif not value or len(value.encode("utf-8")) > 4000 or "\x00" in value:
        raise ValueError("粘贴内容须为 1–4000 字节文本")
    return [{"tool":kind, "target":app, "value":value}]


def response_schema():
    fields = {
        "install": ["package"], "open": ["package"], "note": ["filename", "text"],
        "open_file": ["filename"], "browse": ["url"], "screen": [], "windows": [], "system": []
    }
    variants = []
    for tool, arguments in fields.items():
        properties = {"tool": {"type": "string", "enum": [tool]}}
        properties.update({key: {"type": "string"} for key in arguments})
        variants.append({"type": "object", "properties": properties, "required": list(properties),
                         "additionalProperties": False})
    return {"type": "object", "properties": {
        "desktop": {"type": "array", "items": {"anyOf": variants}, "maxItems": 6},
        "reply": {"type": "string"}
    }, "required": ["desktop", "reply"], "additionalProperties": False}


def docker(*args, timeout=30, check=True):
    result = subprocess.run(["docker", *args], capture_output=True, timeout=timeout)
    if check and result.returncode:
        raise ValueError(result.stderr.decode("utf-8", "replace")[-1200:] or "Docker 操作失败")
    return result


def machine(bot):
    return "gdbox-desktop-" + str(uuid.UUID(bot))


@functools.lru_cache(maxsize=4)
def available_cpus(image):
    # Docker Desktop and remote engines can have a different CPU set from the host Python process.
    result = docker("run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL",
                    "--security-opt=no-new-privileges", "--entrypoint", "python3", image,
                    "-c", "import json,os;print(json.dumps(sorted(os.sched_getaffinity(0))))")
    return tuple(json.loads(result.stdout))


def choose_cpu_pair(available, assignments):
    usage = dict.fromkeys(available, 0)
    for cpuset in assignments:
        used = set()
        for span in cpuset.split(",") if cpuset else []:
            lo, _, hi = span.partition("-")
            used.update(range(int(lo), int(hi or lo) + 1))
        # Older GNOME images with no explicit CPU set pin their GUI to the first two CPUs.
        for cpu in used or available[:2]:
            if cpu in usage:
                usage[cpu] += 1
    return ",".join(str(cpu) for cpu in sorted(available, key=lambda cpu: (usage[cpu],cpu))[:2])


def start_or_attach(bot, name):
    info = docker("container", "inspect", name, check=False)
    if not info.returncode:
        item = json.loads(info.stdout)[0]
        if item["Config"]["Labels"].get("gdbox.desktop.bot") != bot:
            raise ValueError("同名容器不属于该 Bot")
        if item["State"]["Running"]:
            return item
    with _admission:
        active = docker("ps", "-q", "--filter", "label=gdbox.desktop.bot").stdout.decode().splitlines()
        configured = os.environ.get("GDBOX_MAX_ACTIVE_DESKTOPS")
        if configured is not None:
            if not configured.isascii() or not configured.isdecimal() or int(configured) < 1:
                raise ValueError("GDBOX_MAX_ACTIVE_DESKTOPS 必须是正整数")
            count = len(active)
            if count >= int(configured):
                raise ValueError(f"桌面已满（{count}/{configured}），现有桌面可继续使用，请稍后重试")
        if info.returncode:
            image = docker("image", "inspect", IMAGE, check=False)
            if image.returncode:
                raise ValueError("桌面镜像尚未就绪，请重新运行本地 Bot 启动器")
            workstation = "GDBOX_WORKSTATION=1" in json.loads(image.stdout)[0]["Config"]["Env"]
            limits = ["--memory=2g", "--pids-limit=512", "--shm-size=256m"]
            if workstation:
                profile = BUILD.parent / "chromium-seccomp.json"
                limits = ["--memory=6g", "--pids-limit=1024", "--shm-size=512m",
                          "--security-opt", "seccomp=" + str(profile)]
            network = name + "-net"
            if docker("network", "inspect", network, check=False).returncode:
                docker("network", "create", network)
            docker("create", "--name", name, "--label", "gdbox.desktop.bot=" + bot,
                   "--init", "--restart", "unless-stopped", "--security-opt", "no-new-privileges",
                   "--network", network, "--publish", "127.0.0.1::6080", "--cpus=2", *limits,
                   "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m,mode=1777",
                   "--mount", "type=volume,src=" + name + "-home,dst=/home/bot",
                   "--mount", "type=volume,src=gdbox-project-" + bot + ",dst=/workspace,readonly",
                   IMAGE)
            info = docker("container", "inspect", name)
        item = json.loads(info.stdout)[0]
        if item["Config"]["Labels"].get("gdbox.desktop.bot") != bot:
            raise ValueError("同名容器不属于该 Bot")
        if not item["State"]["Running"]:
            if "GDBOX_WORKSTATION=1" in item["Config"]["Env"]:
                assignments = []
                if active:
                    assignments = [entry["HostConfig"]["CpusetCpus"] for entry in
                                   json.loads(docker("container", "inspect", *active).stdout)]
                pair = choose_cpu_pair(available_cpus(item["Image"]), assignments)
                docker("update", "--cpuset-cpus", pair, name)
            docker("start", name)
        return item


def ensure(bot):
    name = machine(bot)
    with _locks[uuid.UUID(bot).int % len(_locks)]:
        item = start_or_attach(bot, name)
        gnome = "GDBOX_DESKTOP_SESSION=gnome" in item["Config"]["Env"]
        deadline = time.monotonic() + (65 if gnome else 20)
        while time.monotonic() < deadline:
            # Docker can assign a new loopback port if the desktop restarts during login.
            port = docker("port", name, "6080/tcp", check=False).stdout.decode().strip().rpartition(":")[2]
            if not port.isdigit():
                time.sleep(.3)
                continue
            url = f"http://127.0.0.1:{int(port)}"
            try:
                with urllib.request.urlopen(url + "/vnc.html", timeout=1) as response:
                    if response.status == 200:
                        if not gnome or guest_ready(name):
                            return name, url
            except OSError:
                pass
            time.sleep(.3)
        raise ValueError("桌面启动超时，请重试")


def guest_ready(name):
    # noVNC can accept connections while the nested compositor still shows a black frame.
    # After the first mapped application, empty desktops are legitimate and stay usable.
    probe = """
    cd /tmp/gdbox-desktop || exit 1
    test -s gnome-display.json || exit 1
    test "$GDBOX_WORKSTATION" = 1 || exit 0
    test ! -f first-window-ready || exit 0
    if test $(( $(date +%s) - $(stat -c %Y token) )) -lt 30; then
        python3 /opt/gdbox/desktop_apps.py windows | grep -q . || exit 1
    fi
    touch first-window-ready
    """
    return docker("exec", "--user", "bot", name, "sh", "-c", probe, check=False).returncode == 0


def suspend(bot):
    name = machine(bot)
    with _locks[uuid.UUID(bot).int % len(_locks)]:
        live = docker("ps", "-q", "--no-trunc", "--filter", "name=^/" + name + "$",
                      "--filter", "label=gdbox.desktop.bot=" + bot).stdout.decode().strip()
        if live:
            # Stop the immutable container ID, never another process that reused its name.
            docker("stop", "--time", "20", live, timeout=45)
    return {"reply":"桌面已休眠。已保存的文件和已安装的软件会在下次连接时恢复。"}


def connection(bot):
    name, url = ensure(bot)
    token = docker("exec", name, "cat", "/tmp/gdbox-desktop/token").stdout.decode().strip()
    path = quote("websockify?token=" + token, safe="")
    return {"url": url + "/vnc.html#autoconnect=true&resize=scale&path=" + path}


def package_name(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9][a-z0-9.+-]{0,80}", value):
        raise ValueError("请输入有效的 Debian 软件包名称")
    return value


def in_desktop(name, *args, timeout=30):
    return docker("exec", "--user", "bot", name, "python3", "/opt/gdbox/desktop_apps.py", *args,
                  timeout=timeout).stdout


def execute(bot, actions):
    if not isinstance(actions, list) or not 1 <= len(actions) <= 6:
        raise ValueError("桌面操作清单无效")
    name, _ = ensure(bot)
    receipts = []
    image = None
    for action in actions:
        kind = action["tool"]
        if kind in INPUT_ACTIONS:
            try:
                receipt = in_desktop(name, kind, action["target"], action["value"])
            except ValueError as err:
                last = str(err).strip().splitlines()[-1]
                raise ValueError(last.removeprefix("ValueError: ")) from err
            receipts.append(receipt.decode().strip())
            image = base64.b64encode(in_desktop(name, "screen")).decode("ascii")
        elif kind == "install":
            package = package_name(action["package"])
            receipt = docker("exec", "--user", "bot", name, "install-app", package, timeout=1250)
            receipts.append(receipt.stdout.decode().strip())
        elif kind == "open":
            package = package_name(action["package"])
            receipts.append(in_desktop(name, "open", package).decode().strip())
        elif kind == "browse":
            url = action.get("url", "")
            if not isinstance(url, str) or len(url) > 2048 or urlsplit(url).scheme not in {"https", "http"} or not urlsplit(url).hostname:
                raise ValueError("浏览器需要有效的网页地址")
            receipts.append(in_desktop(name, "browse", url).decode().strip())
        elif kind == "open_file":
            filename = action.get("filename", "")
            if not isinstance(filename, str) or not re.fullmatch(r"[\w \-]{1,80}\.(?:txt|md|png|jpg|pdf)", filename):
                raise ValueError("请选择桌面上的文档或图片")
            receipts.append(in_desktop(name, "open_file", filename).decode().strip())
        elif kind == "screen":
            image = base64.b64encode(in_desktop(name, "screen")).decode("ascii")
            receipts.append("已截取当前桌面")
        elif kind == "windows":
            windows = in_desktop(name, "windows").decode().strip()
            receipts.append("当前窗口：" + (windows or "桌面"))
        elif kind == "system":
            info = docker("exec", "--user", "bot", name, "cat", "/etc/os-release").stdout.decode()
            distro = next(line.split("=", 1)[1].strip('"') for line in info.splitlines() if line.startswith("PRETTY_NAME="))
            session = docker("exec", name, "printenv", "GDBOX_DESKTOP_SESSION", check=False)
            shell = {b"plasma": "KDE Plasma", b"gnome": "GNOME 51"}.get(session.stdout.strip(), "LXDE")
            receipts.append(distro + " · " + docker("exec", name, "uname", "-m").stdout.decode().strip() + " · " + shell)
        elif kind == "note":
            filename, body = action.get("filename"), action.get("text")
            if not isinstance(filename, str) or not re.fullmatch(r"[\w \-]{1,80}\.(?:txt|md)", filename):
                raise ValueError("桌面文档需要 .txt 或 .md 文件名")
            if not isinstance(body, str) or not 0 < len(body.encode()) <= 12000:
                raise ValueError("文档内容须在 12 KB 以内")
            receipts.append(in_desktop(name, "note", filename, body).decode().strip())
        else:
            raise ValueError("未知的桌面操作")
    return {"reply": "\n".join(receipts), "image": image}
