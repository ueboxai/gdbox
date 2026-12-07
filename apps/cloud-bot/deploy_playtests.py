"""Provision only GDBox playtest resources and exact per-game Cloudflare custom domains."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
import time
import shutil
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parent
BUCKET = "gdbox-playtests"
ZONE = "uebox.ai"
WRANGLER = "wrangler@4.171.0"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--also-state", type=Path, action="append", default=[], help="一并迁移同一运营方原先部署的工作台")
    parser.add_argument("--preserve-domain",action="append",default=[],help="保留现有 Worker 的其他自定义域名")
    project = parser.add_mutually_exclusive_group()
    project.add_argument("--rotate", type=uuid.UUID, help="轮换一个工作台的发布凭据")
    project.add_argument("--revoke", type=uuid.UUID, help="撤销一个工作台的发布凭据")
    args = parser.parse_args()
    state = args.state.resolve()
    states = {}
    for directory in [state,*args.also_state]:
        for b in json.loads((directory/"local-bots.json").read_bytes()):
            ident = str(uuid.UUID(b["id"]))
            if ident in states and states[ident] != directory:
                raise ValueError("两份安装包含同一个工作台")
            states[ident] = directory
    bots = list(states)
    with tempfile.TemporaryDirectory() as temp:
        directory = Path(temp)
        shutil.copyfile(ROOT / "playtest_worker.mjs", directory / "worker.mjs")
        shutil.copyfile(ROOT / "playtest_access.mjs", directory / "playtest_access.mjs")
        routes = ["play." + ZONE, "publish-play." + ZONE] + ["play-" + b + "." + ZONE for b in bots]
        routes = sorted(set(routes + args.preserve_domain))
        if any(not host.endswith("."+ZONE) or "/" in host or "*" in host for host in routes):
            raise ValueError("保留域名必须属于当前发布区域")
        config = {"name": "gdbox-playtests", "main": "worker.mjs", "compatibility_date": "2026-05-01",
                  "workers_dev": False, "preview_urls": False, "vars": {"ZONE": ZONE},
                  "routes": [{"pattern": host, "custom_domain": True} for host in routes],
                  "r2_buckets": [{"binding": "GAMES", "bucket_name": BUCKET}]}
        (directory / "wrangler.json").write_text(json.dumps(config))
        def wrangler(*command, check=True, data=None, capture=False):
            argv = [shutil.which("npx"), "--yes", WRANGLER, *command]
            for attempt in range(4):
                result = subprocess.run(argv,env=dict(os.environ,npm_config_registry="https://registry.npmjs.org"),
                    cwd=directory,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
                diagnostic = (result.stderr + result.stdout).decode("utf8","replace").lower()
                transient = any(word in diagnostic for word in ("timed out","fetch failed","econnreset","503 service"))
                if not result.returncode or not transient or attempt == 3:
                    break
                time.sleep(2**attempt)
            if not capture:
                sys.stdout.buffer.write(result.stdout)
                sys.stderr.buffer.write(result.stderr)
            if check and result.returncode:
                raise RuntimeError("Cloudflare 操作失败：" + " ".join(command[:2]))
            return result
        account = json.loads(wrangler("whoami", "--json", capture=True, check=False).stdout)
        if not account.get("loggedIn"):
            wrangler("login", "--scopes", "account:read", "user:read", "zone:read", "workers:write",
                     "workers_scripts:write", "workers_routes:write")
        if wrangler("r2", "bucket", "info", BUCKET, check=False).returncode:
            wrangler("r2", "bucket", "create", BUCKET)
        selected = args.rotate or args.revoke
        if selected and str(selected) not in bots:
            raise ValueError("该工作台不属于此安装")
        def put_hash(bot, value):
            record = directory/"publisher-hash"
            record.write_text(value,encoding="ascii")
            wrangler("r2","object","put",BUCKET+"/publishers/"+bot,"--remote","--file",str(record))
        for bot in ([str(selected)] if selected else bots):
            registry = states[bot]/"publishers"
            registry.mkdir(mode=0o700,exist_ok=True)
            key_file = registry/(bot+".key")
            pending = registry/(bot+".pending")
            revoked = registry/(bot+".revoked")
            if args.revoke or (revoked.exists() and not args.rotate):
                # Persist intent first. A retry completes a partially finished revocation.
                revoked.touch()
                put_hash(bot,"revoked")
                key_file.unlink(missing_ok=True)
                pending.unlink(missing_ok=True)
                continue
            if key_file.exists() and not args.rotate and not pending.exists():
                continue
            if not pending.exists():
                if not key_file.exists() and not args.rotate:
                    # Never overwrite another operator's existing project registration silently.
                    old = wrangler("r2","object","get",BUCKET+"/publishers/"+bot,"--remote","--pipe",check=False,capture=True)
                    if old.returncode and b"specified key does not exist" not in (old.stdout+old.stderr).lower():
                        raise RuntimeError("无法确认发布凭据是否已存在，已停止写入")
                    if old.returncode == 0 and old.stdout.strip():
                        raise ValueError("此工作台已注册，请显式使用 --rotate 重新颁发")
                with pending.open("x",encoding="ascii") as f:
                    f.write("p1_"+secrets.token_hex(32))
                pending.chmod(0o600)
            put_hash(bot,hashlib.sha256(pending.read_bytes()).hexdigest())
            pending.replace(key_file)
            revoked.unlink(missing_ok=True)
        if not selected:
            # Keep the player-session signing secret on Cloudflare. Publisher keys never sign tickets.
            listed = wrangler("secret","list",capture=True,check=False)
            if listed.returncode:
                diagnostic = (listed.stdout+listed.stderr).lower()
                if b"10007" not in diagnostic and b"worker does not exist" not in diagnostic:
                    raise RuntimeError("不能核对现有 Worker secrets，请检查权限或网络")
                wrangler("deploy")
                listed=wrangler("secret","list",capture=True)
            if "SESSION_SIGNING_KEY" not in {x["name"] for x in json.loads(listed.stdout)}:
                wrangler("secret","put","SESSION_SIGNING_KEY",data=secrets.token_hex(32).encode())
            wrangler("deploy")
    print("公网托管已连接，可从 Bot 发布试玩。")


if __name__ == "__main__":
    main()
