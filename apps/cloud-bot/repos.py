"""One bare Git repository per workstation, served over Git's smart HTTP protocol.

Two branches matter:
- `main`: the user's. Devices push it; the runner may fast-forward it only while the project
  has no local copy (a project the AI builds on the server).
- `workstation`: the agent's. Only the runner pushes it.

The rules live in a pre-receive hook that reads who is pushing from the environment the API sets
for `git http-backend`; non-fast-forward pushes and branch deletion are refused outright.
"""
import os
import re
import shutil
import subprocess
from pathlib import Path

HOOK = """#!/bin/sh
zero=0000000000000000000000000000000000000000
while read old new ref; do
  if [ "$new" = "$zero" ]; then echo "不允许删除分支 $ref" >&2; exit 1; fi
  case "$GDBOX_ROLE:$ref" in
    runner:refs/heads/workstation) ;;
    runner:refs/heads/main)
      if [ "$GDBOX_MAIN_WRITABLE" != "1" ]; then echo "项目有本地副本，工作台不能直接改主分支" >&2; exit 1; fi ;;
    device:refs/heads/workstation) echo "工作台分支只由工作台提交" >&2; exit 1 ;;
    device:refs/heads/*) ;;
    *) echo "不允许推送 $ref" >&2; exit 1 ;;
  esac
done
exit 0
"""

SAFE = re.compile(r"^[0-9a-f-]{36}$")


def git(*args, cwd=None):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, check=True)


class Repos:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def path(self, workstation):
        if not SAFE.match(workstation):
            raise ValueError("工作台编号无效")
        return self.root / (workstation + ".git")

    def ensure(self, workstation):
        repo = self.path(workstation)
        if not (repo / "HEAD").is_file():
            repo.mkdir(parents=True, exist_ok=True)
            git("init", "--bare", "--initial-branch=main", str(repo))
            git("config", "receive.denyNonFastForwards", "true", cwd=repo)
            git("config", "receive.denyDeletes", "true", cwd=repo)
            git("config", "http.receivepack", "true", cwd=repo)
        hook = repo / "hooks" / "pre-receive"
        if not hook.is_file() or hook.read_text(encoding="utf-8") != HOOK:
            hook.write_text(HOOK, encoding="utf-8", newline="\n")
            hook.chmod(0o755)
        return repo

    def remove(self, workstation):
        shutil.rmtree(self.path(workstation), ignore_errors=True)

    def backend(self, workstation, rest, method, query, headers, body, role, main_writable):
        """Run `git http-backend` as CGI. Returns (status, headers, body)."""
        self.ensure(workstation)
        env = {
            "PATH": os.environ.get("PATH", ""),
            "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
            "GIT_PROJECT_ROOT": str(self.root),
            "GIT_HTTP_EXPORT_ALL": "1",
            "PATH_INFO": f"/{workstation}.git/{rest}",
            "REQUEST_METHOD": method,
            "QUERY_STRING": query,
            "CONTENT_TYPE": headers.get("Content-Type", ""),
            "CONTENT_LENGTH": str(len(body)),
            "REMOTE_USER": role,
            "REMOTE_ADDR": "127.0.0.1",
            "GDBOX_ROLE": role,
            "GDBOX_MAIN_WRITABLE": "1" if main_writable else "0",
        }
        if headers.get("Git-Protocol"):
            env["GIT_PROTOCOL"] = headers["Git-Protocol"]
        if headers.get("Content-Encoding"):
            env["HTTP_CONTENT_ENCODING"] = headers["Content-Encoding"]
        out = subprocess.run(["git", "http-backend"], input=body, env=env, capture_output=True, timeout=600)
        head, _, payload = out.stdout.partition(b"\r\n\r\n")
        if not _:
            head, _, payload = out.stdout.partition(b"\n\n")
        status, response_headers = 200, []
        for line in head.decode("latin-1").splitlines():
            name, _, value = line.partition(":")
            if name.lower() == "status":
                status = int(value.strip().split()[0])
            elif name:
                response_headers.append((name.strip(), value.strip()))
        if out.returncode and status == 200:
            status = 500
        return status, response_headers, payload
