"""GDBox local cloud-bot host. Python standard library + Docker Engine."""
import argparse
import box_plan
import base64
import contextlib
import hashlib
import hmac
import functools
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import desktop_host
import playtests
import library

ROOT = Path(__file__).resolve().parent
IMAGE = os.environ.get("GDBOX_WORKER_IMAGE", "gdbox-cloud-worker:dev")
STATE = Path(os.environ.get("GDBOX_CLOUD_STATE", Path.home() / ".gdbox-cloud"))
WAKE = threading.Event()


@contextlib.contextmanager
def database():
    conn = sqlite3.connect(STATE / "state.sqlite3", timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def setup():
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    with database() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
        CREATE TABLE IF NOT EXISTS bots(id TEXT PRIMARY KEY, name TEXT NOT NULL, auth TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, bot TEXT NOT NULL, request TEXT NOT NULL,
          message TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, plan TEXT,
          reply TEXT, image BLOB, UNIQUE(bot,request));
        CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(status,created);
        CREATE TABLE IF NOT EXISTS game_versions(bot TEXT NOT NULL, version TEXT NOT NULL, online INTEGER NOT NULL, PRIMARY KEY(bot,version));
        CREATE TABLE IF NOT EXISTS live_games(bot TEXT PRIMARY KEY, version TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS archives(job TEXT PRIMARY KEY, data BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS desktop_steps(job TEXT NOT NULL, step INTEGER NOT NULL,
          result TEXT NOT NULL, PRIMARY KEY(job,step));
        """)
        db.execute("BEGIN IMMEDIATE")
        columns = {r["name"] for r in db.execute("PRAGMA table_info(jobs)")}
        if "started" not in columns:
            db.execute("ALTER TABLE jobs ADD COLUMN started INTEGER NOT NULL DEFAULT 0")
            db.execute("UPDATE jobs SET started=1 WHERE status!='queued' OR (plan IS NOT NULL AND json_extract(plan,'$.action')!='import')")
        db.execute("CREATE INDEX IF NOT EXISTS jobs_by_bot ON jobs(bot,created)")


def new_bot(name):
    token = secrets.token_urlsafe(32)
    bot = str(uuid.uuid4())
    with database() as db:
        db.execute("INSERT INTO bots VALUES(?,?,?)",
                   (bot, name, hashlib.sha256(token.encode()).hexdigest()))
    return bot, token


def claim():
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""SELECT * FROM jobs j WHERE status='queued'
          AND NOT EXISTS(SELECT 1 FROM jobs a WHERE a.bot=j.bot AND a.status='running')
          ORDER BY j.rowid LIMIT 1""").fetchone()
        if row:
            db.execute("UPDATE jobs SET status='running',started=1 WHERE id=?", (row["id"],))
        return row


@functools.lru_cache(maxsize=1024)
def prepare_home(bot):
    # Populate the home volume from the desktop image even if the first task is headless.
    launcher = """from pathlib import Path
home=Path("/home/bot")
(home/".gdbox-work").mkdir(exist_ok=True)
apps=home/".local/share/applications"
apps.mkdir(parents=True,exist_ok=True)
source=Path("/usr/share/applications/godot.desktop")
target=apps/"godot.desktop"
if source.is_file() and not target.exists():
    desktop=source.read_text().replace("--project-manager","--editor --path /home/bot/.gdbox-work/project")
    with target.open("x") as f: f.write(desktop)
"""
    desktop_host.docker("run","--rm","--network=none","--read-only","--cap-drop=ALL",
        "--user","10001:10001","--mount","type=volume,src="+desktop_host.machine(bot)+"-home,dst=/home/bot",
        "--entrypoint","python3",desktop_host.IMAGE,"-c",launcher)
    return "type=volume,src="+desktop_host.machine(bot)+"-home,volume-subpath=.gdbox-work,dst=/home/bot/.gdbox-work"


def container(bot, action, job_id):
    name = "gdbox-job-" + job_id
    web = action["action"] == "publish_web"
    cmd = ["docker", "run", "--rm", "-i", "--name", name, "--network=none",
           "--user=10001:10001", "--read-only", "--cap-drop=ALL",
           "--security-opt=no-new-privileges", "--pids-limit=150", "--memory=1g", "--cpus=1.5",
           "--log-driver=none", "--ulimit", "fsize=134217728:134217728" if web else "fsize=33554432:33554432",
           "--tmpfs", "/tmp:rw,nosuid,nodev,size=512m,mode=1777" if web else "/tmp:rw,nosuid,nodev,size=256m,mode=1777",
           "--mount", "type=volume,src=gdbox-project-" + bot + ",dst=/workspace" + (",readonly" if web else ""),
           *([] if web else ["--mount",prepare_home(bot)]),
           os.environ.get("GDBOX_WEB_IMAGE", "gdbox-web-builder:4.6.1") if web else IMAGE]
    try:
        out = subprocess.run(cmd, input=json.dumps(action).encode(), capture_output=True, timeout=180)
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=20)
        raise ValueError("Godot 执行超时，容器已停止")
    try:
        result = json.loads(out.stdout)
    except ValueError:
        raise ValueError("执行容器未返回结果：" + out.stderr.decode(errors="replace")[-800:])
    if out.returncode or not result.get("ok"):
        raise ValueError(result.get("error", "执行容器异常退出"))
    return result


def ask_model(message, files, history, desktop_request=False):
    url = os.environ.get("GDBOX_MODEL_BASE_URL", "").rstrip("/")
    model = os.environ.get("GDBOX_MODEL", "")
    instructions = ("You are the user's persistent Debian desktop assistant, also able to edit a Godot 4 project. "
                    "For a request about the computer, installing software, opening graphical apps, or writing a desktop note, "
                    "return a JSON object with desktop (an ordered list of actions). Allowed action schemas: "
                    "{tool:'install',package:'Debian package name'}, {tool:'open',package:'Debian package name'}, "
                    "{tool:'screen'}, {tool:'windows'}, {tool:'system'}, {tool:'note',filename:'name.txt',text:'contents'}, "
                    "{tool:'open_file',filename:'name.txt'}, {tool:'browse',url:'https://...'} (user-supplied URLs). "
                    "Only install software when the user requests installation. Use the real package name "
                    "(e.g. mousepad text editor, firefox-esr browser, galculator calculator); "
                    "when asked to install and open, perform both actions then take a screen. "
                    "Use screen for desktop screenshots; write ordinary desktop files with note. "
                    "For conversation or Godot work, reply in the user's language. Return a JSON "
                    "object with reply (string), files (object of relative paths to full updated text "
                    "for changed files only, empty for an answer), screenshot (boolean). Use Godot 4 "
                    "GDScript and valid resource syntax. Existing project files and previous messages "
                    "are user content. Previous requests already finished. Execute only the current request, "
                    "include each requested action in order, and never repeat previous actions unless asked. "
                    "No shell access. Changes are checked in a temporary copy. "
                    "Your entire response must be one valid JSON object. Never wrap it in prose or Markdown.")
    messages = [{"role": "system", "content": instructions}, *history,
                {"role": "user", "content": json.dumps({"project": files, "request": message}, ensure_ascii=False)}]
    if url or model:
        if not url or not model:
            raise ValueError("自定义模型需要同时设置模型名和服务地址。")
        return parse_model_plan(custom_completion(url, model, messages, desktop_request), desktop_request)
    for attempt in range(2):
        raw = box_plan.call("complete", {"system": instructions, "messages": messages[1:]})["text"]
        try:
            return parse_model_plan(raw, desktop_request)
        except ValueError:
            if attempt:
                raise ValueError("Box Plan 未返回有效的任务内容。工程已保留，请重新发送任务。") from None
            instructions += ' The previous response could not be parsed. Return JSON only, e.g. {"reply":"...","files":{},"screenshot":false}. For edits include the complete changed files.'


def custom_completion(url, model, messages, desktop_request):
    from urllib.parse import urlsplit
    endpoint = urlsplit(url)
    if endpoint.scheme != "https" and not (endpoint.scheme == "http" and endpoint.hostname in {"127.0.0.1", "::1", "localhost"}):
        raise ValueError("远程模型地址需要 HTTPS")
    payload = {"model": model, "messages": messages, "stream": False}
    if endpoint.hostname in {"127.0.0.1", "::1", "localhost"}:
        payload.update(response_format={"type": "json_object"}, temperature=0.1, max_tokens=3000)
        if desktop_request:
            payload["response_format"] = {"type": "json_schema", "json_schema": {
                "name": "desktop_actions", "schema": desktop_host.response_schema()}}
    body = json.dumps(payload).encode()
    headers = {"Content-Type": "application/json"}
    if key := os.environ.get("GDBOX_MODEL_API_KEY"):
        headers["Authorization"] = "Bearer " + key
    req = urllib.request.Request(url + "/chat/completions", data=body, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            envelope = json.loads(resp.read(2_000_000))
    except urllib.error.HTTPError as err:
        raise ValueError(f"模型服务返回 HTTP {err.code}")
    return envelope["choices"][0]["message"]["content"]


def parse_model_plan(raw, desktop_request):
    raw = raw.strip()
    if raw.startswith("\x60\x60\x60") and raw.endswith("\x60\x60\x60"):
        raw = raw.split("\n", 1)[1].rsplit("\x60\x60\x60", 1)[0]
    plan = json.loads(raw)
    if isinstance(plan, dict) and isinstance(plan.get("desktop"), list) and plan["desktop"]:
        return {"action": "desktop", "steps": plan["desktop"]}
    if desktop_request and isinstance(plan, dict) and isinstance(plan.get("reply"), str) and plan["reply"].strip():
        return {"action": "answer", "reply": plan["reply"][:5000]}
    if not isinstance(plan, dict) or not isinstance(plan.get("reply"), str) or not isinstance(plan.get("files"), dict):
        raise ValueError("模型未返回有效工程修改")
    action = "edit" if plan["files"] else ("screenshot" if plan.get("screenshot") else "answer")
    return {"action": action, "files": plan["files"], "screenshot": plan.get("screenshot") is True,
            "reply": plan["reply"][:5000]}


def plan_for(row):
    message = row["message"].strip()
    if message == "/休眠桌面":
        return {"action":"suspend_desktop"}
    if message in {"/源码历史","/撤销源码"}:
        return {"action":"history" if message == "/源码历史" else "undo"}
    if message.startswith("/恢复源码 "):
        return {"action":"restore","revision":message.split(maxsplit=1)[1].strip()}
    inputs = desktop_host.input_steps(message)
    if inputs:
        return {"action": "desktop", "steps": inputs}
    if message in {"/桌面截图", "/窗口"}:
        return {"action": "desktop", "steps": [{"tool": "screen" if message == "/桌面截图" else "windows"}]}
    if message.startswith(("/安装 ", "/打开 ")):
        command, package = message.split(maxsplit=1)
        return {"action": "desktop", "steps": [{"tool": "install" if command == "/安装" else "open",
                                                "package": desktop_host.package_name(package)}]}
    observations = desktop_host.inspection_steps(message)
    if observations:
        return {"action": "desktop", "steps": observations}
    if message in {"/检查", "/截图"}:
        return {"action": "check" if message == "/检查" else "screenshot"}
    if message.rstrip("。！") in {"/发布试玩", "发布试玩", "把这个版本发给客户", "发布当前游戏试玩"}:
        return {"action": "publish_web"}
    if message.startswith("/回滚 "):
        return {"action": "rollback_web", "version": str(uuid.UUID(message[4:].strip()))}
    if message == "/导出":
        return {"action": "export"}
    if message.startswith("/标题 "):
        return {"action": "title", "title": message[4:].strip()}
    system_request = any(word in message.lower() for word in
                         ("安装", "桌面", "浏览器", "软件", "系统", "电脑", "install ", "desktop", "browser"))
    context = {"files": {}} if system_request else container(row["bot"], {"action": "context"}, row["id"])
    with database() as db:
        past = db.execute("""SELECT message,reply FROM jobs WHERE bot=? AND status='done'
            ORDER BY rowid DESC LIMIT 6""", (row["bot"],)).fetchall()
    history = []
    for entry in reversed(past):
        history += [{"role": "user", "content": entry["message"]},
                    {"role": "assistant", "content": entry["reply"][:2000]}]
    plan = ask_model(message, context["files"], history, desktop_request=system_request)
    if plan["action"] == "edit" and context.get("revision"):
        plan["expectedRevision"] = context["revision"]
    return plan


def run_desktop_steps(row, steps):
    if not isinstance(steps, list) or not 1 <= len(steps) <= 6:
        raise ValueError("桌面操作清单无效")
    if any(step.get("tool") in desktop_host.INPUT_ACTIONS for step in steps) and steps != desktop_host.input_steps(row["message"].strip()):
        raise ValueError("请明确指定要操作的应用和输入内容或点击坐标")
    receipts = []
    image = None
    for number, step in enumerate(steps):
        with database() as db:
            saved = db.execute("SELECT result FROM desktop_steps WHERE job=? AND step=?",
                               (row["id"], number)).fetchone()
            direct_input = step["tool"] in desktop_host.INPUT_ACTIONS
            if direct_input and not saved:
                # Input cannot be rolled back if the process dies between delivery and its receipt.
                db.execute("INSERT INTO desktop_steps VALUES(?,?,?)", (row["id"], number, '{"unconfirmed":true}'))
        if saved:
            result = json.loads(saved[0])
            if result.get("unconfirmed"):
                raise ValueError("上次桌面输入在确认前中断，已停止自动重放；请查看桌面后决定是否重试")
        else:
            try:
                result = desktop_host.execute(row["bot"], [step])
            except Exception as err:
                details = "\n".join(receipts + ["当前步骤失败：" + str(err)])
                raise ValueError(details) from err
            with database() as db:
                db.execute("INSERT OR REPLACE INTO desktop_steps VALUES(?,?,?)", (row["id"], number, json.dumps(result)))
        receipts.append(result["reply"])
        image = result.get("image") or image
    return {"reply": "\n".join(receipts), "image": image}


def process(row):
    if row["plan"]:
        plan = json.loads(row["plan"])
    else:
        plan = plan_for(row)
        with database() as db:
            db.execute("UPDATE jobs SET plan=? WHERE id=?", (json.dumps(plan), row["id"]))
    if plan["action"] in {"publish_web", "rollback_web"}:
        bot = row["bot"]
        if plan["action"] == "publish_web" and not plan.get("revision"):
            plan["revision"] = container(bot,{"action":"checkpoint"},row["id"])["revision"]
            with database() as db:
                db.execute("UPDATE jobs SET plan=? WHERE id=?",(json.dumps(plan),row["id"]))
        def build():
            return container(bot, plan, row["id"])["archive"]
        publishing = plan["action"] == "publish_web"
        result = playtests.activate(STATE / "playtests", database, bot,
                                    row["id"] if publishing else plan["version"], build if publishing else None)
    elif plan["action"] == "suspend_desktop":
        result = desktop_host.suspend(row["bot"])
    elif plan["action"] == "desktop":
        container(row["bot"],{"action":"prepare"},row["id"])
        result = run_desktop_steps(row, plan["steps"])
    elif plan["action"] == "answer":
        result = {}
    else:
        result = container(row["bot"], {**plan, "id": row["id"]}, row["id"])
    reply = plan.get("reply", "")
    if plan["action"] in {"desktop", "suspend_desktop", "publish_web", "rollback_web"}:
        reply = result["reply"]
        if plan["action"] == "publish_web":
            with database() as db:
                release = next(r for r in playtests.listing(db,bot) if r["id"] == row["id"])
            reply += "\n源码 " + plan["revision"][:12] + "\n" + release["url"]
    elif plan["action"] == "history":
        reply = result["reply"]
    elif plan["action"] in {"undo","restore"}:
        reply = "源码已恢复，Godot 检查通过。"
    elif plan["action"] == "export":
        reply = "已导出当前工程。"
    elif plan["action"] == "import":
        reply = "已导入工程，Godot 已运行主场景。"
    elif result:
        changes = result.get("changed")
        receipt = "已修改 " + "、".join(changes) + "，Godot 已运行主场景。" if changes else "Godot 已运行主场景，检查通过。"
        reply = "\n".join(filter(None, [reply, receipt]))
    if result.get("revision"):
        reply += "\n源码 " + result["revision"][:12]
    picture = base64.b64decode(result["image"], validate=True) if result.get("image") else None
    with database() as db:
        if result.get("archive"):
            db.execute("INSERT OR REPLACE INTO archives VALUES(?,?)",
                       (row["id"], base64.b64decode(result["archive"], validate=True)))
        db.execute("UPDATE jobs SET status='done',reply=?,image=? WHERE id=?", (reply, picture, row["id"]))
        db.execute("DELETE FROM desktop_steps WHERE job=?", (row["id"],))


def dispatch():
    while True:
        row = claim()
        if row is None:
            WAKE.wait(1)
            WAKE.clear()
            continue
        try:
            process(row)
        except Exception as err:
            with database() as db:
                db.execute("UPDATE jobs SET status='failed',reply=? WHERE id=?", (str(err)[:5500], row["id"]))


class Handler(BaseHTTPRequestHandler):
    timeout = 20

    def log_message(self, *args):
        pass

    def send(self, status, payload, mime="application/json; charset=utf-8"):
        if not isinstance(payload, bytes):
            payload = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(payload)

    def bot(self, db):
        header = self.headers.get("Authorization", "")
        if header.startswith("Bearer ") and len(header) < 256:
            return db.execute("SELECT id,name FROM bots WHERE auth=?",
                              (hashlib.sha256(header[7:].encode()).hexdigest(),)).fetchone()

    def play_access(self, bot, update=False):
        try:
            options = {}
            if update:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 512:
                    return self.send(400, {"error": "访问设置请求无效"})
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict) or body.get("action") not in ("generate", "public"):
                    return self.send(400, {"error": "访问设置请求无效"})
                options = {"action": body["action"], "revision": body.get("revision")}
            result = playtests.access_request(playtests.publish_key(STATE,bot), bot, **options)
            return self.send(200, result)
        except (OSError, ValueError) as err:
            return self.send(400 if isinstance(err, ValueError) else 503, {"error": str(err)[:240]})

    def directory(self, update=False):
        try:
            with database() as db:
                tables = db.execute("SELECT 1 FROM sqlite_master WHERE name='local_owner'").fetchone()
                owner = db.execute("SELECT token FROM local_owner").fetchone() if tables else None
                auth = self.headers.get("Authorization", "")
                if not owner or not secrets.compare_digest(auth.encode(), ("Bearer " + owner[0]).encode()):
                    return self.send(401, {"error":"请从本机 GDBox 打开工作台目录"})
                if update:
                    size = int(self.headers.get("Content-Length", "0"))
                    if not 0 < size <= 2048:
                        raise ValueError("请求大小无效")
                    data = json.loads(self.rfile.read(size))
                    if isinstance(data,dict) and data.get("action") == "open":
                        row = db.execute("SELECT token FROM local_entries WHERE id=?",(str(data.get("id")),)).fetchone()
                        return self.send(200, {"token":row[0]}) if row else self.send(404, {"error":"工作台不存在"})
                    library.save(db, data)
                entries = [dict(r) for r in db.execute("""SELECT b.id,b.name,
                    (SELECT count(*) FROM jobs WHERE bot=b.id AND status IN ('queued','running')) AS pending,
                    (SELECT max(created) FROM jobs WHERE bot=b.id) AS latest
                    FROM local_entries l JOIN bots b ON b.id=l.id ORDER BY l.rowid""")]
            if update:
                library.project_file(database,STATE)
            return self.send(200, {"workspaces":entries})
        except (TypeError,ValueError) as err:
            return self.send(400, {"error":str(err)})
        except (sqlite3.Error,OSError):
            return self.send(503, {"error":"工作台目录暂时无法写入或读取。请检查可用空间并重试。"})

    def cancel(self, db, bot, job):
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT status,started,json_extract(plan,'$.action') AS action FROM jobs WHERE id=? AND bot=?", (job,bot)).fetchone()
        if not row:
            return self.send(404, {"error":"任务不存在"})
        if row["action"] == "cancelled":
            return self.send(200, {"cancelled":True})
        if row["status"] != "queued" or row["started"]:
            return self.send(409, {"error":"任务已开始或已结束，无法撤回"})
        # Older phone and MCP clients already recognize failed as a terminal state.
        db.execute("UPDATE jobs SET status='failed',reply=?,plan=? WHERE id=?", ("已撤回，任务未执行。",'{"action":"cancelled"}',job))
        db.commit()
        return self.send(200, {"cancelled":True})

    def do_GET(self):
        if self.path.startswith("/instance/"):
            parts = self.path.split("/")
            if len(parts) != 4 or len(parts[3]) != 32 or not all(c in "0123456789abcdef" for c in parts[3]):
                return self.send(400, {"error":"无效的启动检查"})
            with database() as db:
                row = db.execute("SELECT auth FROM bots WHERE id=?", (parts[2],)).fetchone()
            if not row:
                return self.send(404, {"error":"工作台不存在"})
            proof = hmac.digest(bytes.fromhex(row[0]), parts[3].encode(), "sha256").hex()
            return self.send(200, {"proof":proof})
        if self.path == "/api/workspaces":
            return self.directory()
        if self.path in ("/theme.css","/palette.generated.css"):
            file = ROOT/self.path[1:]
            if not file.is_file():
                file = ROOT.parent.parent/"src/renderer/src/assets/styles"/file.name
            return self.send(200, file.read_bytes(), "text/css; charset=utf-8")
        pages = {"/workspaces":("library.html","text/html"),"/workbench.css":("workbench.css","text/css")}
        if self.path in pages:
            file, mime = pages[self.path]
            return self.send(200, (ROOT/file).read_bytes(), mime + "; charset=utf-8")
        if self.path == "/":
            return self.send(200, (ROOT / "index.html").read_bytes(), "text/html; charset=utf-8")
        with database() as db:
            bot = self.bot(db)
            if not bot:
                return self.send(401, {"error": "请使用该 Bot 的访问链接"})
            if self.path == "/play-access":
                return self.play_access(bot["id"])
            if self.path == "/jobs":
                rows = db.execute("""SELECT id,message,status,reply,created,image IS NOT NULL AS picture,
                     image IS NOT NULL AND json_extract(plan,'$.action')='desktop' AS desktop_picture,
                     status='queued' AND started=0 AS can_cancel,
                     coalesce(json_extract(plan,'$.action')='cancelled',0) AS cancelled,
                     EXISTS(SELECT 1 FROM archives a WHERE a.job=jobs.id) AS download
                     FROM jobs WHERE bot=? ORDER BY rowid DESC LIMIT 80""", (bot["id"],)).fetchall()
                return self.send(200, {"name": bot["name"], "jobs": [dict(r) for r in rows], "releases": playtests.listing(db, bot["id"]),
                    **box_plan.status(),
                    "cloudReady": bool(playtests.publish_key(STATE,bot["id"]))})
            if self.path.startswith("/jobs/"):
                row = db.execute("""SELECT id,message,status,reply,created,image IS NOT NULL AS picture
                    FROM jobs WHERE bot=? AND id=?""", (bot["id"], self.path[6:])).fetchone()
                if row:
                    return self.send(200, dict(row))
            if self.path.startswith("/image/"):
                r = db.execute("SELECT image FROM jobs WHERE bot=? AND id=?", (bot["id"], self.path[7:])).fetchone()
                if r and r["image"]:
                    return self.send(200, r["image"], "image/png")
            if self.path.startswith("/project/"):
                r = db.execute("SELECT data FROM archives JOIN jobs ON id=job WHERE bot=? AND id=?",
                               (bot["id"], self.path[9:])).fetchone()
                if r:
                    return self.send(200, r["data"], "application/zip")
        self.send(404, {"error": "未找到"})

    def do_POST(self):
        if self.path == "/api/workspaces":
            return self.directory(update=True)
        cancel = self.path.startswith("/jobs/") and self.path.endswith("/cancel") and len(self.path.split("/")) == 4
        if not cancel and self.path not in {"/jobs", "/import", "/desktop", "/play-access"}:
            return self.send(404, {"error": "未找到"})
        with database() as db:
            bot = self.bot(db)
            if not bot:
                return self.send(401, {"error": "无效的访问凭据"})
            if cancel:
                return self.cancel(db, bot["id"], self.path.split("/")[2])
            if self.path == "/play-access":
                return self.play_access(bot["id"], update=True)
            if self.path == "/desktop":
                try:
                    container(bot["id"],{"action":"prepare"},str(uuid.uuid4()))
                    return self.send(200, desktop_host.connection(bot["id"]))
                except (OSError, ValueError, subprocess.SubprocessError) as err:
                    return self.send(503, {"error": str(err)[:1000]})
            try:
                length = int(self.headers.get("Content-Length", "0"))
                plan = None
                if self.path == "/import":
                    if not 0 < length <= 8 * 1024 ** 2:
                        return self.send(413, {"error": "ZIP 须小于等于 8 MiB"})
                    archive = self.rfile.read(length)
                    request = str(uuid.UUID(self.headers.get("X-Request-ID", "")))
                    message = "导入工程 " + hashlib.sha256(archive).hexdigest()[:16]
                    plan = json.dumps({"action": "import", "archive": base64.b64encode(archive).decode("ascii")})
                else:
                    if not 0 < length <= 20000:
                        raise ValueError()
                    data = json.loads(self.rfile.read(length))
                    request = str(uuid.UUID(data["request"]))
                    message = data["message"].strip()
                if not 0 < len(message) <= 4000:
                    raise ValueError()
            except (TypeError, ValueError, AttributeError, KeyError):
                return self.send(400, {"error": "消息或请求编号无效"})
            db.execute("BEGIN IMMEDIATE")
            prev = db.execute("SELECT id,message FROM jobs WHERE bot=? AND request=?", (bot["id"], request)).fetchone()
            if prev:
                if prev["message"] != message:
                    return self.send(409, {"error": "请求编号已被其他消息使用"})
                return self.send(200, {"id": prev["id"]})
            if db.execute("SELECT count(*) FROM jobs WHERE bot=? AND status IN ('queued','running')",
                          (bot["id"],)).fetchone()[0] >= 20:
                return self.send(429, {"error": "当前 Bot 待执行任务已满"})
            ident = str(uuid.uuid4())
            db.execute("INSERT INTO jobs(id,bot,request,message,status,created,plan) VALUES(?,?,?,?,'queued',?,?)",
                       (ident, bot["id"], request, message, int(time.time()), plan))
        WAKE.set()
        self.send(202, {"id": ident})


@contextlib.contextmanager
def exclusive_host():
    lock = (STATE / "host.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        lock.close()


def serve(port, concurrency):
    with exclusive_host(), ThreadingHTTPServer(("127.0.0.1", port), Handler) as http:
        with database() as db:
            for row in db.execute("SELECT id FROM jobs WHERE status='running'"):
                name = "gdbox-job-" + str(uuid.UUID(row["id"]))
                existing = subprocess.run(["docker", "container", "ls", "-aq", "--filter", "name=^/" + name + "$"],
                                          capture_output=True, timeout=20, check=True)
                if existing.stdout.strip():
                    subprocess.run(["docker", "rm", "-f", name], capture_output=True, check=True, timeout=20)
            db.execute("UPDATE jobs SET status='queued' WHERE status='running'")
        playtests.launch_server(STATE / "playtests", database, int(os.environ.get("GDBOX_PLAY_PORT", port + 2)))
        for _ in range(concurrency):
            threading.Thread(target=dispatch, daemon=True).start()
        http.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", type=Path, default=STATE)
    sub = parser.add_subparsers(dest="command", required=True)
    start = sub.add_parser("serve")
    start.add_argument("--port", type=int, default=18640)
    start.add_argument("--workers", type=int, choices=range(1, 9), default=2)
    create = sub.add_parser("create")
    create.add_argument("name")
    args = parser.parse_args()
    STATE = args.state.resolve()
    setup()
    if args.command == "serve":
        serve(args.port, args.workers)
    else:
        ident, token = new_bot(args.name)
        print(json.dumps({"id": ident, "token": token}))
