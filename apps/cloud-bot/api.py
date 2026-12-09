"""Workstation server HTTP API.

Two kinds of callers, two kinds of bearer tokens:
- devices (GDBox, ReBox) under /v1, scoped to one account;
- runners under /runner, scoped to one workstation and issued by the scheduler.

Plain HTTP on a configurable address. A self-hosted server sits behind the owner's reverse proxy
for TLS; nothing here trusts forwarded headers.
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import repos as git_repos
import store as model

MAX_BODY = 4 * 1024 * 1024
MAX_GIT_BODY = 1024 * 1024 * 1024
LONG_POLL = 25


class Unauthorized(Exception):
    pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60
    server_version = "gdbox-workstation"
    sys_version = ""

    def log_message(self, *args):
        pass

    @property
    def store(self):
        return self.server.store

    # -- plumbing -------------------------------------------------------------------------

    def reply(self, status, payload=None):
        body = b"" if payload is None else json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise model.Invalid("请求体无效") from None
        if not 0 <= length <= MAX_BODY:
            raise model.Invalid("请求体过大")
        raw = self.rfile.read(length) if length else b"{}"
        self.consumed = True
        try:
            data = json.loads(raw)
        except ValueError:
            raise model.Invalid("请求体不是 JSON") from None
        if not isinstance(data, dict):
            raise model.Invalid("请求体无效")
        return data

    def bearer(self):
        header = self.headers.get("Authorization", "")
        return header[7:] if header.startswith("Bearer ") else None

    def device(self):
        found = self.store.device(self.bearer())
        if not found:
            raise Unauthorized()
        return found

    def runner(self):
        found = self.store.runner(self.bearer())
        if not found:
            raise Unauthorized()
        return found

    def handle_any(self, method):
        self.consumed = False
        try:
            return self.route(method)
        finally:
            self.drain()

    def drain(self):
        """Read a body the route didn't need. On a kept-alive HTTP/1.1 connection, unread bytes
        would be parsed as the start of the next request."""
        if self.consumed:
            return
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            self.close_connection = True
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            length = -1
        if 0 < length <= MAX_BODY:
            self.rfile.read(length)
        elif length != 0:
            self.close_connection = True

    def route(self, method):
        url = urlsplit(self.path)
        self.query = {k: v[-1] for k, v in parse_qs(url.query).items()}
        parts = [p for p in url.path.split("/") if p]
        try:
            if parts[:1] == ["v1"]:
                return self.device_route(method, parts[1:])
            if parts[:1] == ["runner"]:
                return self.runner_route(method, parts[1:])
            if parts[:1] == ["git"] and len(parts) >= 3 and parts[1].endswith(".git") and method in ("GET", "POST"):
                return self.git_route(method, parts[1][:-4], "/".join(parts[2:]), url.query)
            if parts == ["health"] and method == "GET":
                return self.reply(200, {"ok": True})
            return self.reply(404, {"error": "未找到"})
        except (Unauthorized, model.Revoked):
            return self.reply(401, {"error": "登录已失效，请重新连接服务器"})
        except model.NotFound as err:
            return self.reply(404, self.failure(err))
        except model.Conflict as err:
            return self.reply(409, self.failure(err))
        except model.Invalid as err:
            return self.reply(400, self.failure(err))
        except (ValueError, TypeError) as err:
            return self.reply(400, {"error": str(err) or "请求无效"})

    @staticmethod
    def failure(err):
        payload = {"error": str(err) or "请求无效"}
        if err.code:
            payload["code"] = err.code
        return payload

    def do_GET(self):
        self.handle_any("GET")

    def do_POST(self):
        self.handle_any("POST")

    def do_PATCH(self):
        self.handle_any("PATCH")

    def do_PUT(self):
        self.handle_any("PUT")

    def do_DELETE(self):
        self.handle_any("DELETE")

    def wait_seconds(self):
        return max(0, min(int(self.query.get("wait", "0")), LONG_POLL))

    # -- devices --------------------------------------------------------------------------

    def device_route(self, method, p):
        s = self.store
        if p == ["login"] and method == "POST":
            data = self.body()
            return self.reply(200, s.login(data.get("invite"), data.get("name")))
        if p == ["pair"] and method == "POST":
            data = self.body()
            return self.reply(200, s.pair(data.get("code"), data.get("name")))

        me = self.device()
        account = me["account"]
        if p == ["me"] and method == "GET":
            return self.reply(200, {"device": me["id"], "name": me["name"]})
        if p == ["pairings"] and method == "POST":
            return self.reply(200, s.new_pairing(account))
        if p == ["devices"] and method == "GET":
            return self.reply(200, {"devices": s.devices(account)})
        if len(p) == 2 and p[0] == "devices" and method == "DELETE":
            s.revoke(account, p[1])
            return self.reply(204)

        if p == ["workstations"]:
            if method == "GET":
                return self.reply(200, {"workstations": s.workstations(account)})
            if method == "POST":
                data = self.body()
                created = s.create_workstation(account, data.get("name"), data.get("permission", "ask"),
                                               data.get("localCopy") is True)
                self.server.repos.ensure(created["id"])
                return self.reply(201, created)
        if len(p) == 2 and p[0] == "workstations":
            if method == "GET":
                return self.reply(200, s.workstation(account, p[1]))
            if method == "PATCH":
                data = self.body()
                return self.reply(200, s.update_workstation(account, p[1], data.get("name"), data.get("permission"),
                                                            data.get("archived"), data.get("localCopy")))
            if method == "DELETE":
                s.delete_workstation(account, p[1])
                self.server.repos.remove(p[1])
                return self.reply(204)
        if len(p) == 3 and p[0] == "workstations" and p[2] == "tasks" and method == "GET":
            return self.reply(200, {"tasks": s.tasks(account, p[1], self.query.get("before"),
                                                     self.query.get("limit", "50"))})
        if len(p) == 3 and p[0] == "workstations" and p[2] == "messages" and method == "POST":
            data = self.body()
            result = s.send(account, p[1], data.get("request"), data.get("text"), data.get("steer") is True)
            return self.reply(200 if result["duplicate"] else 202, result)
        if len(p) == 3 and p[0] == "tasks" and p[2] == "stop" and method == "POST":
            return self.reply(200, s.stop(account, p[1]))
        if p == ["approvals"] and method == "GET":
            return self.reply(200, {"approvals": s.pending_approvals(account, self.query.get("workstation"))})
        if len(p) == 2 and p[0] == "approvals" and method == "POST":
            return self.reply(200, s.decide(account, me["id"], p[1], self.body().get("verdict")))
        if p == ["events"] and method == "GET":
            return self.events(me)
        return self.reply(404, {"error": "未找到"})

    def events(self, me):
        workstation = self.query.get("workstation")
        if "before" in self.query or ("latest" in self.query and workstation):
            # Newest page of one workstation (a chat opening), plus the cursor to follow from.
            before = self.query.get("before")
            found, cursor = self.store.events_page(me["account"], workstation or "", None if before in (None, "") else before,
                                                   self.query.get("limit", "500"))
            return self.reply(200, {"events": found, "cursor": cursor})
        if "latest" in self.query:
            return self.reply(200, {"events": [], "cursor": self.store.latest_seq(me["account"])})
        after = int(self.query.get("after", "0"))
        deadline = time.monotonic() + self.wait_seconds()
        while True:
            found = self.store.events(me["account"], after, workstation, self.query.get("limit", "200"))
            # Checked before every reply: a device revoked while its poll was open gets nothing more.
            if not self.store.device_alive(me["id"]):
                raise Unauthorized()
            if found or time.monotonic() >= deadline:
                return self.reply(200, {"events": found, "cursor": found[-1]["seq"] if found else after})
            self.store.wait(1)

    # -- git ------------------------------------------------------------------------------

    def raw_body(self):
        """Request body for git: plain or chunked (git sends large pushes chunked)."""
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            self.consumed = True
            parts, total = [], 0
            while True:
                size = int(self.rfile.readline().split(b";")[0].strip() or b"0", 16)
                if size == 0:
                    self.rfile.readline()
                    break
                total += size
                if total > MAX_GIT_BODY:
                    raise model.Invalid("推送内容超过服务器上限")
                parts.append(self.rfile.read(size))
                self.rfile.readline()
            return b"".join(parts)
        length = int(self.headers.get("Content-Length", "0") or 0)
        if not 0 <= length <= MAX_GIT_BODY:
            raise model.Invalid("推送内容超过服务器上限")
        self.consumed = True
        return self.rfile.read(length) if length else b""

    def git_route(self, method, workstation, rest, query):
        """Smart HTTP for one workstation's repository: its owner's devices, or its own runner."""
        token = self.bearer()
        device = self.store.device(token)
        if device:
            ws = self.store.workstation(device["account"], workstation)
            role, main_writable = "device", True
        else:
            runner = self.store.runner(token)
            if not runner or runner["id"] != workstation:
                raise Unauthorized()
            role, main_writable = "runner", not runner["local_copy"]
            ws = runner
        body = self.raw_body() if method == "POST" else b""
        status, headers, payload = self.server.repos.backend(
            ws["id"], rest, method, query, self.headers, body, role, main_writable)
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    # -- runners --------------------------------------------------------------------------

    def runner_route(self, method, p):
        s = self.store
        ws = self.runner()["id"]
        if p == ["claim"] and method == "POST":
            deadline = time.monotonic() + self.wait_seconds()
            while True:
                task = s.claim(ws, self.bearer())
                if task or time.monotonic() >= deadline:
                    return self.reply(200, {"task": task})
                s.wait(1)
        if len(p) == 3 and p[0] == "tasks" and p[2] == "control" and method == "GET":
            deadline = time.monotonic() + self.wait_seconds()
            while True:
                control = s.control(ws, p[1])
                if control["stop"] or control["steers"] or time.monotonic() >= deadline:
                    return self.reply(200, control)
                s.wait(1)
        if len(p) == 4 and p[0] == "tasks" and p[2] == "steers" and method == "POST":
            s.take_steer(ws, p[1], p[3])
            return self.reply(204)
        if len(p) == 3 and p[0] == "tasks" and p[2] == "progress" and method == "POST":
            s.progress(ws, p[1], self.body().get("data"))
            return self.reply(204)
        if len(p) == 3 and p[0] == "tasks" and p[2] == "checkpoint" and method == "PUT":
            s.checkpoint(ws, p[1], self.body().get("data"))
            return self.reply(204)
        if len(p) == 3 and p[0] == "tasks" and p[2] == "approvals" and method == "POST":
            d = self.body()
            return self.reply(201, s.request_approval(ws, p[1], d.get("tool"), d.get("summary"), d.get("detail"),
                                                      d.get("allowAlways") is True,
                                                      d.get("ttl", model.APPROVAL_TTL), d.get("call")))
        if len(p) == 2 and p[0] == "approvals" and method == "GET":
            deadline = time.monotonic() + self.wait_seconds()
            while True:
                status = s.approval_status(ws, p[1])
                if status != "pending" or time.monotonic() >= deadline:
                    return self.reply(200, {"status": status})
                s.wait(1)
        if len(p) == 3 and p[0] == "tasks" and p[2] == "finish" and method == "POST":
            d = self.body()
            s.finish(ws, p[1], d.get("status"), d.get("reply", ""), d.get("kept", []), d.get("external", []))
            return self.reply(204)
        return self.reply(404, {"error": "未找到"})


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, store, repos=None):
        self.store = store
        self.repos = repos or git_repos.Repos(store.path.parent / "repos")
        super().__init__(address, Handler)

    def handle_error(self, request, client_address):
        # Git and browsers drop kept-alive connections; that is not a server error.
        import sys
        if not isinstance(sys.exc_info()[1], (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            super().handle_error(request, client_address)


def sweeper(store, stop, every=10):
    while not stop.wait(every):
        try:
            store.expire_approvals()
        except Exception:
            pass


def serve(store, host, port):
    # No task recovery here: runners keep working while the API restarts, and only the
    # scheduler knows whether a runner is really gone.
    server = Server((host, port), store)
    stop = threading.Event()
    threading.Thread(target=sweeper, args=(store, stop), daemon=True).start()
    try:
        server.serve_forever()
    finally:
        stop.set()
