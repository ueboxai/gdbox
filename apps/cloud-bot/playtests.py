"""Versioned, origin-isolated static game releases. The owner API stays on a separate port."""
import base64
import contextlib
import hashlib
import io
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
ASSET = r"index(?:\.[a-z0-9_-]+)*\.(?:html|js|wasm|pck|png)"
REQUIRED = {"index.html", "index.js", "index.wasm", "index.pck"}
ZONE = "uebox.ai"
PORT = 18642


def mime(name):
    return {".pck": "application/octet-stream", ".wasm": "application/wasm",
            ".js": "text/javascript"}.get(Path(name).suffix) or mimetypes.guess_type(name)[0] or "application/octet-stream"


def origin(bot, online):
    return f"https://play-{bot}.{ZONE}" if online else f"http://{bot}.localhost:{PORT}"


def prepare(root, bot, version, encoded):
    dest = root / bot / version
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        stage = Path(temp) / "release"
        stage.mkdir()
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(encoded, validate=True))) as archive:
            entries = archive.infolist()
            names = {i.filename for i in entries}
            if (not REQUIRED <= names or len(names) != len(entries) or len(entries) > 20
                    or sum(i.file_size for i in entries) > 128 * 1024**2):
                raise ValueError("Web 构建文件不完整或超过 128 MiB")
            for entry in entries:
                if not re.fullmatch(ASSET, entry.filename) or not entry.file_size:
                    raise ValueError("Web 构建包含无效文件")
                target = stage / entry.filename
                with archive.open(entry) as src, target.open("xb") as out:
                    shutil.copyfileobj(src, out)
        if not dest.exists():
            stage.rename(dest)
    return dest


def launch_server(root, database, port):
    global PORT
    class Game(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_HEAD(self):
            self.serve_file(False)

        def do_GET(self):
            self.serve_file(True)

        def serve_file(self, body):
            match = re.fullmatch(f"({UUID})\\.localhost:{port}", self.headers.get("Host", ""))
            if not match:
                return self.send_error(404)
            bot = match[1]
            path = self.path.partition("?")[0]
            if path == "/":
                with database() as db:
                    active = db.execute("SELECT version FROM live_games WHERE bot=?", (bot,)).fetchone()
                if not active:
                    return self.send_error(404)
                self.send_response(302)
                self.send_header("Location", "/v/" + active[0] + "/index.html")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return
            route = re.fullmatch(f"/v/({UUID})/({ASSET})", path)
            if not route:
                return self.send_error(404)
            file = root / bot / route[1] / route[2]
            if not file.is_file():
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", mime(file.name))
            self.send_header("Content-Length", str(file.stat().st_size))
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if body:
                with file.open("rb") as src, contextlib.suppress(ConnectionError):
                    shutil.copyfileobj(src, self.wfile)

    server = ThreadingHTTPServer(("127.0.0.1", port), Game)
    PORT = server.server_port
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def browser_check(url, ticket=None):
    script = Path(__file__).with_name("playtest_check.mjs")
    command = ["node", str(script), url] + (["--preview-ticket-stdin"] if ticket else [])
    run = subprocess.run(command, input=(ticket or "").encode("ascii"), capture_output=True,
                         timeout=240 if url.startswith("https://") else 75)
    if run.returncode:
        raise ValueError("浏览器未成功启动游戏：" + run.stderr.decode("utf-8", "replace")[-700:])


def publish_key(state, bot):
    file = state/"publishers"/(str(uuid.UUID(bot))+".key")
    if not file.is_file():
        return None
    key = file.read_text(encoding="ascii").strip()
    if not re.fullmatch("p1_[0-9a-f]{64}", key):
        raise ValueError("项目发布凭据格式不正确，请重新连接该工作台")
    return key


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def cloud_open(request, timeout):
    # Uploads use a content hash or set the same live version. A password change
    # returns a one-time secret and must never be replayed after a lost response.
    retryable = request.method == "GET" or "/upload/" in request.full_url
    for attempt in range(3):
        try:
            return urllib.request.build_opener(NoRedirect).open(request, timeout=timeout)
        except urllib.error.HTTPError as err:
            if not retryable or err.code not in (502, 503, 504) or attempt == 2:
                raise
            err.close()
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            if not retryable or attempt == 2:
                raise
        time.sleep(2 ** attempt)


def access_request(key, bot, *, preview=False, action=None, revision=None):
    if not key:
        raise ValueError("公网发布凭据尚未配置")
    headers = {"Authorization": "Bearer " + key, "User-Agent": "GDBox-Publisher/0.3.2 (+https://uebox.ai)"}
    data = None
    if action is not None:
        if action not in ("generate", "public") or not isinstance(revision, str) or not re.fullmatch(r"new|[a-f0-9]{32}", revision):
            raise ValueError("无效的访问设置，请重新打开设置")
        headers["If-Match"] = revision
        data = action.encode("ascii")
    path = f"https://publish-play.{ZONE}/access/{bot}" + ("/preview" if preview else "")
    request = urllib.request.Request(path, data=data, method="PUT" if data else "GET", headers=headers)
    try:
        with cloud_open(request, timeout=15) as response:
            return json.load(response)
    except urllib.error.HTTPError as err:
        if err.code == 409:
            raise ValueError("访问设置已变更，请重新打开设置") from err
        raise ValueError(f"云端访问设置请求失败（HTTP {err.code}）") from err


def cloud_put(bot, path, data, key):
    url = f"https://publish-play.{ZONE}/upload/{bot}/{path}"
    request = urllib.request.Request(url, data=data, method="PUT", headers={"User-Agent": "GDBox-Publisher/0.3.2 (+https://uebox.ai)", "Authorization": "Bearer " + key, "X-Content-SHA256": hashlib.sha256(data).hexdigest()})
    with cloud_open(request, timeout=100) as response:
        if response.status != 204:
            raise ValueError("云端发布未确认")


def activate(root, database, bot, version, build=None):
    version = str(uuid.UUID(version))
    with database() as db:
        record = db.execute("SELECT online FROM game_versions WHERE bot=? AND version=?", (bot, version)).fetchone()
    dest = root / bot / version
    if build:
        if not dest.is_dir():
            prepare(root, bot, version, build())
    elif not record or not dest.is_dir():
        raise ValueError("该项目没有这个可回滚版本")
    key = publish_key(root.parent,bot)
    online = bool(key)
    with database() as db:
        old = db.execute("SELECT g.online FROM game_versions g JOIN live_games l ON l.bot=g.bot AND l.version=g.version WHERE g.bot=?", (bot,)).fetchone()
    if not online and ((record and record[0]) or (old and old[0])):
        raise ValueError("请恢复公网发布凭据后再更新线上版本")
    suffix = "/v/" + version + "/index.html"
    try:
        browser_check(origin(bot, False) + suffix)
        if online:
            for file in dest.iterdir():
                cloud_put(bot, "v/" + version + "/" + file.name, file.read_bytes(), key)
            browser_check(origin(bot, True) + suffix, access_request(key, bot, preview=True)["ticket"])
            cloud_put(bot, "live", version.encode("ascii"), key)
    except Exception:
        if not record and not online:
            shutil.rmtree(dest)
        raise
    with database() as db:
        db.execute("INSERT INTO game_versions(bot,version,online) VALUES(?,?,?) ON CONFLICT(bot,version) DO UPDATE SET online=excluded.online",
                   (bot, version, int(online)))
        db.execute("INSERT OR REPLACE INTO live_games VALUES(?,?)", (bot, version))
    return {"reply": "公网试玩已就绪。" if online else "本机试玩已就绪。公网托管尚未连接。"}


def listing(db, bot):
    rows = db.execute("""SELECT g.version,g.online,l.version=g.version AS active FROM game_versions g
        LEFT JOIN live_games l ON l.bot=g.bot WHERE g.bot=? ORDER BY g.rowid DESC""", (bot,))
    result = []
    for r in rows:
        url = origin(bot, r["online"])
        result.append({"id": r["version"], "active": bool(r["active"]), "online": bool(r["online"]),
                       "url": url + "/v/" + r["version"] + "/index.html", "stable": f"https://play.{ZONE}/{bot}/" if r["online"] else url + "/"})
    return result
