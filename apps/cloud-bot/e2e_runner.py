"""End-to-end: workstation server + hidden GDBox runner + fake model.

The fake model first asks to write a file (needs approval in 'ask' mode), then answers in text.
Run from the repo root:  python -B apps/cloud-bot/e2e_runner.py [--rebuild]

GDBox is built into .local/runner-e2e/out (not out/, which a running dev GDBox may be using)
and runs with its own data directory, so the GDBox you have open is not touched.
"""
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
HERE = REPO / ".local" / "runner-e2e"
SERVER = REPO / "apps" / "cloud-bot" / "server.py"
STATE = HERE / "state"
USERDATA = HERE / "userdata"
PROJECT = HERE / "project"
API_PORT, PROXY_PORT = 18770, 18771
TARGET = PROJECT / "notes.txt"
calls = []


class FakeModel(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        calls.append({"auth": self.headers.get("Authorization"), "roles": [m.get("role") for m in body["messages"]]})
        tools = {t["function"]["name"]: t["function"] for t in body.get("tools", [])}
        answered = any(m.get("role") == "tool" for m in body["messages"])
        if "write_local_file" in tools and not answered:
            props = tools["write_local_file"]["parameters"].get("properties", {})
            path_key = next(k for k in ("path", "file_path", "filePath") if k in props)
            content_key = next(k for k in ("content", "text") if k in props)
            args = json.dumps({path_key: str(TARGET), content_key: "hello from the workstation\n"})
            delta = {"role": "assistant", "tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                                          "function": {"name": "write_local_file", "arguments": args}}]}
            finish = "tool_calls"
        else:
            delta = {"role": "assistant", "content": "已写好 notes.txt。"}
            finish = "stop"
        chunks = [{"id": "x", "object": "chat.completion.chunk", "model": "fake-model",
                   "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
                  {"id": "x", "object": "chat.completion.chunk", "model": "fake-model",
                   "choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
                  {"id": "x", "object": "chat.completion.chunk", "model": "fake-model", "choices": [],
                   "usage": {"prompt_tokens": 100, "completion_tokens": 10, "total_tokens": 110}}]
        payload = b"".join(b"data: " + json.dumps(c).encode() + b"\n\n" for c in chunks) + b"data: [DONE]\n\n"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def call(method, path, token=None, body=None):
    req = urllib.request.Request(f"http://127.0.0.1:{API_PORT}{path}", method=method,
                                 data=None if body is None else json.dumps(body).encode())
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=40) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else None


def build():
    out = HERE / "out"
    if out.is_dir() and "--rebuild" not in sys.argv:
        return
    shutil.rmtree(out, ignore_errors=True)
    # An absolute outDir: a relative one is resolved against src/renderer for the renderer build.
    subprocess.run(["pnpm", "exec", "electron-vite", "build", "--mode", "production", "--outDir", str(out)],
                   cwd=REPO, check=True, shell=os.name == "nt",
                   env={**os.environ, "NODE_OPTIONS": "--max-old-space-size=4096"})


def main():
    HERE.mkdir(parents=True, exist_ok=True)
    build()
    for path in (STATE, USERDATA, PROJECT):
        shutil.rmtree(path, ignore_errors=True)
    PROJECT.mkdir(parents=True)
    (PROJECT / "project.godot").write_text('config_version=5\n\n[application]\nconfig/name="E2E"\n')
    (HERE / "package.json").write_text(json.dumps({"name": "gdbox", "version": "0.0.0-e2e", "main": "out/main/index.js"}))
    model = ThreadingHTTPServer(("127.0.0.1", 0), FakeModel)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    STATE.mkdir(parents=True)
    (STATE / "models.json").write_text(json.dumps({"upstreams": [{
        "baseUrl": f"http://127.0.0.1:{model.server_address[1]}/v1", "apiKey": "fake-upstream-key",
        "models": ["fake-model"]}]}))
    electron = REPO / "node_modules" / "electron" / "dist" / ("electron.exe" if os.name == "nt" else "electron")
    (STATE / "runner.json").write_text(json.dumps({
        "command": [str(electron), str(HERE)],
        "env": {"GDBOX_PROJECT_DIR": str(PROJECT), "GDBOX_RUNNER_IDLE_SECONDS": "15",
                "GDBOX_USER_DATA_DIR": str(USERDATA)}}))

    py = [sys.executable, "-B", str(SERVER), "--state", str(STATE)]
    account = json.loads(subprocess.check_output(py + ["add-user", "e2e"]))
    log = open(HERE / "servers.log", "w")
    procs = [subprocess.Popen(py + ["api", "--port", str(API_PORT)], stdout=log, stderr=log),
             subprocess.Popen(py + ["proxy", "--port", str(PROXY_PORT)], stdout=log, stderr=log),
             subprocess.Popen(py + ["scheduler", "--server-url", f"http://127.0.0.1:{API_PORT}",
                                    "--model-url", f"http://127.0.0.1:{PROXY_PORT}/v1"], stdout=log, stderr=log)]
    try:
        time.sleep(2)
        token = call("POST", "/v1/login", body={"invite": account["invite"], "name": "e2e-pc"})["token"]
        ws = call("POST", "/v1/workstations", token, {"name": "E2E", "permission": "ask"})["id"]
        call("POST", f"/v1/workstations/{ws}/messages", token,
             {"request": str(uuid.uuid4()), "text": "在项目里写一个 notes.txt"})
        cursor, deadline, outcome = 0, time.time() + 300, None
        while time.time() < deadline and not outcome:
            events = call("GET", f"/v1/events?after={cursor}&wait=20", token)
            for event in events["events"]:
                cursor = event["seq"]
                print(f"{event['kind']:22} {json.dumps(event['data'], ensure_ascii=False)[:200]}", flush=True)
                if event["kind"] == "approval.requested":
                    call("POST", f"/v1/approvals/{event['data']['approval']}", token, {"verdict": "approve"})
                if event["kind"] in ("task.done", "task.failed", "task.stopped"):
                    outcome = event["kind"]
        print("outcome:", outcome)
        print("file written:", TARGET.is_file() and TARGET.read_text(encoding="utf-8").strip())
        print("model calls:", len(calls), "auth seen by upstream:", sorted({c["auth"] for c in calls}))
        return 0 if outcome == "task.done" and TARGET.is_file() else 1
    finally:
        for proc in procs:
            proc.terminate()
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*runner-e2e*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
                       capture_output=True)
        model.shutdown()


if __name__ == "__main__":
    sys.exit(main())
