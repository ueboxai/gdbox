"""Create or reopen a local GDBox bot workspace. Run from any working directory."""
import argparse
from html import escape
import json
import hmac
import hashlib
import secrets
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request
import webbrowser

import host
import desktop_host


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", type=Path, default=host.STATE)
    parser.add_argument("--port", type=int, default=18640)
    parser.add_argument("--no-open", action="store_true")
    parser.add_argument("--entry", type=Path)
    parser.add_argument("--desktop-profile", type=Path, help="Also register the launcher in this GDBox profile")
    args = parser.parse_args()
    host.STATE = args.state.resolve()
    host.setup()
    owner = host.library.bootstrap(host.database, host.STATE)
    with host.database() as db:
        bots = host.library.items(db)
    base = "http://127.0.0.1:" + str(args.port)
    if desktop_host.docker("image", "inspect", host.IMAGE, check=False).returncode:
        repo = host.ROOT.parent.parent
        subprocess.run(["docker","build","--platform","linux/amd64","-t",host.IMAGE,
                        "-f","apps/cloud-bot/Dockerfile","."], cwd=repo, check=True)
    if desktop_host.docker("image", "inspect", desktop_host.IMAGE, check=False).returncode:
        needs_desktop = any(desktop_host.docker("container", "inspect", desktop_host.machine(b["id"]),
                                                check=False).returncode for b in bots)
        if needs_desktop:
            if desktop_host.IMAGE != "gdbox-cloud-desktop:dev":
                raise RuntimeError("请先构建选定的桌面镜像 " + desktop_host.IMAGE)
            subprocess.run(["docker", "build", "-t", desktop_host.IMAGE, str(desktop_host.BUILD)], check=True)
    def ready():
        challenge = secrets.token_hex(16)
        key = hashlib.sha256(bots[0]["token"].encode()).digest()
        expected = hmac.digest(key,challenge.encode(),"sha256").hex()
        url = base + "/instance/" + bots[0]["id"] + "/" + challenge
        try:
            with urllib.request.urlopen(url, timeout=1) as result:
                proof = json.loads(result.read(512)).get("proof")
                return isinstance(proof,str) and hmac.compare_digest(proof,expected)
        except (OSError,ValueError,AttributeError):
            return False
    if not ready():
        env = dict(os.environ)
        with (host.STATE/"service.log").open("ab") as log:
            proc = subprocess.Popen([sys.executable,"-B",str(host.ROOT/"host.py"),"--state",str(host.STATE),
                                     "serve","--port",str(args.port)], env=env, stdin=subprocess.DEVNULL,
                                    stdout=log, stderr=log, start_new_session=os.name!="nt",
                                    creationflags=subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0)
        for _ in range(60):
            if ready():
                break
            if proc.poll() is not None:
                raise RuntimeError("云 Bot 服务未能启动，请查看 " + str(host.STATE/"service.log"))
            time.sleep(.2)
        else:
            raise RuntimeError("云 Bot 服务未就绪")
    entry = (args.entry or host.STATE/"bots.html").resolve()
    target_url = base + "/workspaces#owner=" + owner
    # File is private to the OS user. The capability travels in the URL fragment only.
    page = (host.ROOT / "launcher.html").read_text(encoding="utf8").replace("{{directory}}", escape(target_url, quote=True))
    host.library.atomic_text(entry, page)
    entry.chmod(0o600)
    if args.desktop_profile:
        target = args.desktop_profile.resolve() / "cloud-bot" / "bots.html"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(entry.read_bytes())
        target.chmod(0o600)
    print(entry)
    if not args.no_open:
        webbrowser.open(entry.as_uri())


if __name__ == "__main__":
    main()
