"""Serve Debian package installation inside this guest; run the GUI as bot."""
import json
import os
from pathlib import Path
import pwd
import re
import signal
import socket
import subprocess

address = "/run/gdbox-packages/install.sock"
if os.environ.get("GDBOX_DESKTOP_SESSION") == "gnome":
    # The host grants two CPUs by quota. Match that count for native thread pools.
    os.sched_setaffinity(0, sorted(os.sched_getaffinity(0))[:2])
user = pwd.getpwnam("bot")
Path(address).parent.mkdir(mode=0o755, exist_ok=True)
Path(address).unlink(missing_ok=True)
listener = socket.socket(socket.AF_UNIX)
listener.bind(address)
os.chown(address, user.pw_uid, user.pw_gid)
os.chmod(address, 0o600)
listener.listen(8)
listener.settimeout(1)
gui = subprocess.Popen(["python3", "/opt/gdbox/desktop_session.py"], user=user.pw_uid,
                       group=user.pw_gid, extra_groups=[])
env = dict(os.environ, HOME="/root", DEBIAN_FRONTEND="noninteractive", LC_ALL="C")
apt = ["apt-get", "-o", "DPkg::Lock::Timeout=180", "-o", "Acquire::Retries=2"]


def version(package):
    req = subprocess.run(["dpkg-query", "-W", "-f=" + chr(36) + "{Status} " + chr(36) + "{Version}", package],
                         capture_output=True, text=True, env=env)
    return req.stdout.split()[-1] if req.stdout.startswith("install ok installed ") else None


def install(package):
    if not isinstance(package, str) or not re.fullmatch(r"[a-z0-9][a-z0-9.+-]{0,80}", package):
        raise ValueError("无效的软件包名称")
    if not version(package):
        for args in (["update", "-qq"], ["install", "-y", "--no-install-recommends", package]):
            result = subprocess.run(apt + args, capture_output=True, timeout=600, env=env)
            if result.returncode:
                raise ValueError(result.stderr.decode(errors="replace")[-1200:])
    installed = version(package)
    if not installed:
        raise ValueError("软件包未安装完成")
    return f"已安装 {package} {installed}"


def stop(*_):
    raise SystemExit(0)


signal.signal(signal.SIGTERM, stop)
try:
    while gui.poll() is None:
        try:
            conn, _ = listener.accept()
        except socket.timeout:
            continue
        with conn:
            try:
                conn.settimeout(5)
                line = conn.makefile("rb").readline(256)
                reply = {"ok": True, "message": install(json.loads(line))}
            except Exception as exc:
                reply = {"ok": False, "message": str(exc)}
            try:
                conn.sendall(json.dumps(reply).encode() + b"\n")
            except OSError:
                pass
finally:
    listener.close()
    if gui.poll() is None:
        gui.terminate()
