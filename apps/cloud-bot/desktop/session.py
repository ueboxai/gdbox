"""Run the user's X desktop and its token-authenticated noVNC gateway."""
from pathlib import Path
import os
import secrets
import signal
import subprocess
import time
from appearance import apply

os.umask(0o077)
runtime = Path("/tmp/gdbox-desktop")
runtime.mkdir(mode=0o700, exist_ok=True)
os.environ["XDG_RUNTIME_DIR"] = str(runtime)
token = secrets.token_urlsafe(32)
(runtime / "token").write_text(token)
(runtime / "routes").write_text(token + ": 127.0.0.1:5900\n")
home = Path.home()
session = os.environ.get("GDBOX_DESKTOP_SESSION", "lxde")
if session != "gnome":
    (home / ".config/autostart").mkdir(parents=True, exist_ok=True)
    (home / ".config/autostart/lxpolkit.desktop").write_text("[Desktop Entry]\nType=Application\nHidden=true\n")
    settings = home / ".config/lxsession/LXDE/desktop.conf"
    settings.parent.mkdir(parents=True, exist_ok=True)
    source = settings if settings.exists() else Path("/etc/xdg/lxsession/LXDE/desktop.conf")
    config = source.read_text()
    if "polkit/command=" not in config:
        config = config.replace("[Session]", "[Session]\npolkit/command=/bin/true", 1)
    settings.write_text(config.replace("polkit/command=lxpolkit", "polkit/command=/bin/true"))
    apply()
(home / "Desktop").mkdir(exist_ok=True)
project = home / "Godot 工程"
if not project.is_symlink() and not project.exists():
    project.symlink_to("/workspace/current")

children = []
def start(*command):
    proc = subprocess.Popen(command, start_new_session=True)
    children.append(proc)
    return proc


def wait_for_socket(proc, path):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and proc.poll() is None:
        if path.is_socket():
            return
        time.sleep(.05)
    raise RuntimeError(f"{proc.args[0]} 未就绪：{path.name}")

def terminate(*_):
    raise SystemExit(0)

signal.signal(signal.SIGTERM, terminate)
try:
    start("Xvfb", ":1", "-screen", "0", "1280x800x24", "-nolisten", "tcp", "-noreset")
    for _ in range(100):
        if subprocess.run(["xdpyinfo"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            break
        time.sleep(.1)
    else:
        raise RuntimeError("显示服务启动失败")
    os.environ["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=" + str(runtime / "bus")
    bus = start("dbus-daemon", "--session", "--nofork", "--address=" + os.environ["DBUS_SESSION_BUS_ADDRESS"])
    wait_for_socket(bus, runtime / "bus")
    if session == "gnome":
        start("openbox", "--config-file", "/opt/gdbox/gnome/capture-wm.xml")
        audio = start("pipewire")
        wait_for_socket(audio, runtime / "pipewire-0")
        start("wireplumber")
        start("/opt/gdbox/gnome/start-session")
    elif session == "plasma":
        start("start-gdbox-plasma")
    else:
        start("startlxde")
    start("x11vnc", "-display", ":1", "-rfbport", "5900", "-localhost", "-forever", "-shared",
          "-nopw", "-quiet", "-noxdamage")
    start("websockify", "--web", "/usr/share/novnc", "--token-plugin", "TokenFile",
          "--token-source", str(runtime / "routes"), "6080")
    while all(p.poll() is None for p in children):
        time.sleep(.5)
    failed = next(p for p in children if p.poll() is not None)
    raise RuntimeError(f"桌面组件退出：{failed.args[0]} ({failed.returncode})")
finally:
    for proc in reversed(children):
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
