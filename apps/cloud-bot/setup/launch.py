"""Start a Windows self-host installation and register it in the user's GDBox profile."""
import argparse
from contextlib import contextmanager
import ctypes
from html import escape
import hashlib
import json
import sqlite3
import msvcrt
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import webbrowser

KIT = Path(__file__).resolve().parent
PYTHON = KIT / "python/python.exe"
FLAGS = subprocess.CREATE_NO_WINDOW
MCP_ID = "gdbox_workstation"


def atomic_write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf8", delete=False) as out:
        out.write(text)
        temp = Path(out.name)
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


@contextmanager
def startup_lock(state):
    deadline = time.monotonic() + 300
    with (state / "setup.lock").open("a+b") as lock:
        lock.seek(0)
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("另一项安装或启动仍在进行，请稍后再试")
                time.sleep(.5)
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def docker_path():
    bundled = Path(os.environ["ProgramFiles"]) / "Docker/Docker/resources/bin/docker.exe"
    path = shutil.which("docker") or (str(bundled) if bundled.is_file() else None)
    if not path:
        raise RuntimeError("请安装并启动 Docker Desktop，完成首次设置后重新打开安装器。")
    return path


def engine(cmd):
    def mode():
        try:
            r = subprocess.run([cmd, "info", "--format", "{{.OSType}}"], capture_output=True,
                               timeout=8, creationflags=FLAGS)
            return r.stdout.strip() if r.returncode == 0 else b""
        except subprocess.TimeoutExpired:
            return b""
    kind = mode()
    if not kind:
        desktop = Path(os.environ["ProgramFiles"]) / "Docker/Docker/Docker Desktop.exe"
        if desktop.exists():
            subprocess.Popen([str(desktop)], creationflags=FLAGS)
        for _ in range(60):
            time.sleep(2)
            kind = mode()
            if kind:
                break
    if kind != b"linux":
        raise RuntimeError("请在 Docker Desktop 完成首次启动，切换为 Linux 容器，然后重新打开安装器。")


def register(profile, state, port):
    path = profile / "mcp.json"
    document = json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else {}
    if not isinstance(document, dict) or not isinstance(document.get("mcpServers", {}), dict):
        raise ValueError("GDBox 的 mcp.json 格式有误，请修复后重试。原文件已保留。")
    servers = document.setdefault("mcpServers", {})
    args = [str(KIT / "app/bot_mcp.cjs"), str(state), str(port)]
    config = {"type":"stdio", "command":str(KIT / "node.exe"), "args":args,
              "readOnlyTools":["list_workstations", "get_task"]}
    previous = servers.get(MCP_ID)
    if previous is not None:
        if not isinstance(previous,dict) or previous.get("command") != config["command"] or previous.get("args", [])[:1] != args[:1]:
            raise ValueError("GDBox 已有同名的工作台连接，其配置已保留。请在 MCP 设置中重命名后重试。")
        config = {**previous, "args":args}
    if config != previous:
        servers[MCP_ID] = config
        atomic_write(path, json.dumps(document, ensure_ascii=False, indent=2))
    target = profile / "cloud-bot/bots.html"
    page = (state / "bots.html").read_text(encoding="utf8")
    marker = "<!-- gdbox-selfhost-launcher -->"
    if target.exists():
        old = target.read_text(encoding="utf8")
        if marker not in old and old != page:
            backup = target.with_name("bots-" + hashlib.sha256(old.encode()).hexdigest()[:12] + ".html")
            if not backup.exists():
                atomic_write(backup, old)
    older = "".join('<p><a href="' + escape(p.as_uri(), quote=True) + '">先前的工作台入口</a></p>'
                    for p in sorted(target.parent.glob("bots-*.html")))
    atomic_write(target, page.replace("<!-- previous -->", older) + marker)
    atomic_write(target.with_name("selfhost.json"), json.dumps({"state":str(state),"port":port}))
    return target


def stop_idle_host(state):
    state = state/"state.sqlite3"
    # Stop only this installation's idle host. Open jobs survive a cancelled uninstall.
    db = sqlite3.connect(state) if state.is_file() else None
    try:
        if db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM jobs WHERE status IN ('queued','running') LIMIT 1").fetchone():
                raise RuntimeError("工作台有未完成的任务，结束后再更新或卸载。")
        command = """
        $ErrorActionPreference='Stop'
        $hosts=Get-CimInstance Win32_Process -Filter "Name='python.exe'"
        foreach ($p in $hosts) {
          if ($p.ExecutablePath -eq $env:GDBOX_UNLINK_PY -and
              $p.CommandLine.Contains($env:GDBOX_UNLINK_HOST) -and
              $p.CommandLine.Contains($env:GDBOX_HOST_STATE_SEGMENT)) {
            Stop-Process -Id $p.ProcessId
          }
        }
        """
        subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",command],check=True,
                       creationflags=subprocess.CREATE_NO_WINDOW,
                       env=dict(os.environ,GDBOX_UNLINK_PY=str(KIT/"python/python.exe"),
                                GDBOX_UNLINK_HOST=str(KIT/"app/host.py"),
                                GDBOX_HOST_STATE_SEGMENT=subprocess.list2cmdline(["--state",str(state.parent),"serve"])+" "))
    finally:
        if db:
            db.close()


def images_present(docker, manifest):
    for item in manifest.values():
        result = subprocess.run([docker, "image", "inspect", "--format", "{{.Id}}", item["tag"]],
                                capture_output=True, timeout=12, creationflags=FLAGS)
        if result.returncode or result.stdout.decode().strip() != item["id"]:
            return False
    return True


def run(args):
    state = args.state.resolve()
    state.mkdir(parents=True, exist_ok=True)
    with startup_lock(state):
        docker = docker_path()
        engine(docker)
        manifest = json.loads((KIT / "images.json").read_text())
        if not images_present(docker, manifest):
            if not args.images or not args.images.is_file():
                raise RuntimeError("桌面镜像尚未就绪，请再运行 GDBox Bot 安装包以恢复。")
            subprocess.run([docker, "load", "--input", str(args.images)], check=True, creationflags=FLAGS)
            if not images_present(docker, manifest):
                raise RuntimeError("镜像版本校验失败，请重新运行安装包。")
        code = hashlib.sha256((KIT/"images.json").read_bytes())
        for module in sorted((KIT/"app").glob("*.py")):
            code.update(module.read_bytes())
        version = code.hexdigest()
        stamp = state/"host-build.txt"
        if (state/"state.sqlite3").exists() and (not stamp.exists() or stamp.read_text() != version):
            stop_idle_host(state)
        env = dict(os.environ, GDBOX_DESKTOP_IMAGE=manifest["desktop"]["tag"],
                   GDBOX_WEB_IMAGE=manifest["web"]["tag"], GDBOX_WORKER_IMAGE=manifest["worker"]["tag"])
        env["GDBOX_DESKTOP_PROFILE"] = str(args.profile.resolve())
        env["PATH"] = str(KIT) + os.pathsep + str(Path(docker).parent) + os.pathsep + env.get("PATH","")
        env.setdefault("GDBOX_MAX_ACTIVE_DESKTOPS","8")
        p = subprocess.run([str(PYTHON), "-B", str(KIT/"app/local.py"), "--state", str(state),
                            "--port", str(args.port), "--no-open"],env=env,capture_output=True,creationflags=FLAGS)
        if p.returncode:
            raise RuntimeError("启动工作台失败：" + p.stderr.decode("utf8","replace")[-800:])
        atomic_write(stamp,version)
        target = register(args.profile.resolve(), state, args.port)
        (state/"last-start-error.txt").unlink(missing_ok=True)
    if not args.quiet:
        webbrowser.open(target.as_uri())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", type=Path, default=Path(os.environ["LOCALAPPDATA"]) / "GDBoxBot/data")
    parser.add_argument("--profile", type=Path, default=Path(os.environ["APPDATA"]) / "GDBox")
    parser.add_argument("--port", type=int, default=18650)
    parser.add_argument("--images", type=Path)
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument("--check-images", action="store_true")
    args = parser.parse_args()
    if args.check_images:
        try:
            present = images_present(docker_path(),json.loads((KIT/"images.json").read_text()))
        except (OSError,RuntimeError,subprocess.SubprocessError):
            present = False
        sys.exit(0 if present else 1)
    try:
        run(args)
    except Exception as exc:
        args.state.mkdir(parents=True,exist_ok=True)
        (args.state/"last-start-error.txt").write_text(str(exc),encoding="utf8")
        if not args.quiet:
            ctypes.windll.user32.MessageBoxW(0,str(exc),"GDBox Bot",16)
        sys.exit(1)
