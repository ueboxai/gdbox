"""Workstation server state: accounts, devices, workstations, tasks, events, approvals.

Every rule about who may do what lives here, so the HTTP layer only parses and replies.
Callers pass an account id they have already authenticated; every lookup is scoped by it,
and a workstation of another account is reported as missing, never as forbidden.

SQLite in WAL mode. The API and the model proxy are separate processes on the same file.
"""
import contextlib
import hashlib
import json
import secrets
import sqlite3
import threading
import time
import uuid
from pathlib import Path

PERMISSIONS = ("ask", "auto-edit", "yolo")
VERDICTS = ("approve", "always", "reject")
OPEN = ("queued", "running", "stopping")
FINISHED = ("done", "failed", "stopped")
PAIRING_TTL = 300
APPROVAL_TTL = 30 * 60
MAX_OPEN_TASKS = 50

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS pairings(hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL,
  auth TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS workstations(id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL,
  permission TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, runner TEXT UNIQUE, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, workstation TEXT NOT NULL, request TEXT NOT NULL,
  text TEXT NOT NULL, steer INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, created INTEGER NOT NULL,
  started INTEGER, finished INTEGER, resumed INTEGER NOT NULL DEFAULT 0, merged_into TEXT,
  checkpoint TEXT, reply TEXT, outcome TEXT, UNIQUE(workstation, request));
CREATE INDEX IF NOT EXISTS tasks_open ON tasks(workstation, status, created);
CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY, task TEXT NOT NULL, workstation TEXT NOT NULL,
  tool TEXT NOT NULL, summary TEXT NOT NULL, detail TEXT NOT NULL, allow_always INTEGER NOT NULL,
  status TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, device TEXT);
CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL,
  workstation TEXT NOT NULL, task TEXT, kind TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_by_account ON events(account, seq);
CREATE TABLE IF NOT EXISTS usage(account TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account, day, model));
"""


class Failure(Exception):
    """A business error. `code` is stable and the client translates it; the message is for logs
    and for clients that don't know the code yet."""

    def __init__(self, message="", code=None):
        super().__init__(message)
        self.code = code


class NotFound(Failure):
    pass


class Conflict(Failure):
    pass


class Revoked(Exception):
    """The runner credential was replaced while the request was open."""


class Invalid(Failure):
    pass


def digest(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


def now():
    return int(time.time())


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.changed = threading.Condition()
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)
            columns = {r["name"] for r in db.execute("PRAGMA table_info(workstations)")}
            if "local_copy" not in columns:
                # 0: the project lives only on the server and the runner fast-forwards main itself.
                db.execute("ALTER TABLE workstations ADD COLUMN local_copy INTEGER NOT NULL DEFAULT 0")
            columns = {r["name"] for r in db.execute("PRAGMA table_info(approvals)")}
            if "call" not in columns:
                # The agent's tool call id: a retried request for the same call is the same approval.
                db.execute("ALTER TABLE approvals ADD COLUMN call TEXT")

    @contextlib.contextmanager
    def db(self):
        conn = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    @contextlib.contextmanager
    def write(self):
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            before = db.total_changes
            try:
                yield db
                db.execute("COMMIT")
            except BaseException:
                db.execute("ROLLBACK")
                raise
            changed = db.total_changes != before
        # Only wake long polls when something changed. An empty claim by one idle runner would
        # otherwise wake the other, whose empty claim wakes the first, and so on.
        if changed:
            with self.changed:
                self.changed.notify_all()

    def wait(self, seconds):
        with self.changed:
            self.changed.wait(seconds)

    # -- accounts and devices -------------------------------------------------------------

    def add_account(self, name, invite_ttl=7 * 86400):
        account, invite = str(uuid.uuid4()), secrets.token_urlsafe(18)
        with self.write() as db:
            db.execute("INSERT INTO accounts VALUES(?,?,?)", (account, name, now()))
            db.execute("INSERT INTO invites(hash,account,expires) VALUES(?,?,?)",
                       (digest(invite), account, now() + invite_ttl))
        return account, invite

    def new_invite(self, account, ttl=7 * 86400):
        invite = secrets.token_urlsafe(18)
        with self.write() as db:
            if not db.execute("SELECT 1 FROM accounts WHERE id=?", (account,)).fetchone():
                raise NotFound("账号不存在")
            db.execute("INSERT INTO invites(hash,account,expires) VALUES(?,?,?)",
                       (digest(invite), account, now() + ttl))
        return invite

    def _enroll(self, db, account, name):
        device, token = str(uuid.uuid4()), secrets.token_urlsafe(32)
        db.execute("INSERT INTO devices(id,account,name,auth,created,seen) VALUES(?,?,?,?,?,?)",
                   (device, account, name, digest(token), now(), now()))
        return {"device": device, "token": token}

    def _redeem(self, table, code, name):
        if not isinstance(code, str) or not 8 <= len(code) <= 64:
            raise Invalid("代码无效")
        name = clean(name, 80, "设备名")
        with self.write() as db:
            row = db.execute(f"SELECT account FROM {table} WHERE hash=? AND used=0 AND expires>?",
                             (digest(code), now())).fetchone()
            if not row:
                raise Invalid("代码无效或已过期")
            db.execute(f"UPDATE {table} SET used=1 WHERE hash=?", (digest(code),))
            return self._enroll(db, row["account"], name)

    def login(self, invite, name):
        return self._redeem("invites", invite, name)

    def pair(self, code, name):
        return self._redeem("pairings", code, name)

    def new_pairing(self, account):
        code = secrets.token_urlsafe(12)
        with self.write() as db:
            db.execute("INSERT INTO pairings(hash,account,expires) VALUES(?,?,?)",
                       (digest(code), account, now() + PAIRING_TTL))
        return {"code": code, "expires": now() + PAIRING_TTL}

    def device(self, token):
        """Device for a bearer token, or None. Revoked devices are None from the next request on."""
        if not isinstance(token, str) or not 16 <= len(token) <= 128:
            return None
        with self.db() as db:
            row = db.execute("SELECT id,account,name,seen FROM devices WHERE auth=? AND revoked=0",
                             (digest(token),)).fetchone()
            if row and now() - row["seen"] > 60:
                db.execute("UPDATE devices SET seen=? WHERE id=?", (now(), row["id"]))
        return dict(row) if row else None

    def device_alive(self, device):
        with self.db() as db:
            return bool(db.execute("SELECT 1 FROM devices WHERE id=? AND revoked=0", (device,)).fetchone())

    def devices(self, account):
        with self.db() as db:
            return [dict(r) for r in db.execute(
                "SELECT id,name,created,seen FROM devices WHERE account=? AND revoked=0 ORDER BY created",
                (account,))]

    def revoke(self, account, device):
        with self.write() as db:
            if not db.execute("UPDATE devices SET revoked=1 WHERE id=? AND account=? AND revoked=0",
                              (device, account)).rowcount:
                raise NotFound("设备不存在")

    # -- workstations ---------------------------------------------------------------------

    def _owned(self, db, account, workstation):
        row = db.execute("SELECT * FROM workstations WHERE id=? AND account=?", (workstation, account)).fetchone()
        if not row:
            raise NotFound("工作台不存在", "workstationGone")
        return row

    def create_workstation(self, account, name, permission="ask", local_copy=False):
        name = clean(name, 80, "名称")
        if permission not in PERMISSIONS:
            raise Invalid("权限档位无效")
        ident = str(uuid.uuid4())
        with self.write() as db:
            db.execute("INSERT INTO workstations(id,account,name,permission,created,local_copy) VALUES(?,?,?,?,?,?)",
                       (ident, account, name, permission, now(), 1 if local_copy else 0))
            self._event(db, account, ident, None, "workstation.created", {"name": name, "permission": permission})
        return self.workstation(account, ident)

    def workstation(self, account, ident):
        with self.db() as db:
            row = self._owned(db, account, ident)
            return self._describe(db, row)

    def _describe(self, db, row):
        counts = {r["status"]: r["n"] for r in db.execute(
            "SELECT status,count(*) AS n FROM tasks WHERE workstation=? AND status IN ('queued','running','stopping') GROUP BY status",
            (row["id"],))}
        pending = db.execute("SELECT count(*) FROM approvals WHERE workstation=? AND status='pending' AND expires>?",
                             (row["id"], now())).fetchone()[0]
        state = ("awaiting_approval" if pending else "running" if counts.get("running") or counts.get("stopping")
                 else "queued" if counts.get("queued") else "idle")
        return {"id": row["id"], "name": row["name"], "permission": row["permission"],
                "archived": bool(row["archived"]), "created": row["created"], "state": state,
                "localCopy": bool(row["local_copy"])}

    def workstations(self, account):
        with self.db() as db:
            rows = db.execute("SELECT * FROM workstations WHERE account=? ORDER BY created", (account,)).fetchall()
            return [self._describe(db, r) for r in rows]

    def update_workstation(self, account, ident, name=None, permission=None, archived=None, local_copy=None):
        with self.write() as db:
            self._owned(db, account, ident)
            changes = {}
            if name is not None:
                changes["name"] = clean(name, 80, "名称")
            if permission is not None:
                if permission not in PERMISSIONS:
                    raise Invalid("权限档位无效")
                changes["permission"] = permission
            if archived is not None:
                changes["archived"] = 1 if archived else 0
            if local_copy is not None:
                # Only ever switched on: once someone has a copy, main is theirs to merge into.
                if not local_copy:
                    raise Invalid("本地副本标记不能撤回")
                changes["local_copy"] = 1
            for column, value in changes.items():
                db.execute(f"UPDATE workstations SET {column}=? WHERE id=?", (value, ident))
            if changes:
                self._event(db, account, ident, None, "workstation.updated", changes)
        return self.workstation(account, ident)

    def delete_workstation(self, account, ident):
        with self.write() as db:
            self._owned(db, account, ident)
            if db.execute("SELECT 1 FROM tasks WHERE workstation=? AND status IN ('running','stopping')",
                          (ident,)).fetchone():
                raise Conflict("工作台有正在执行的任务，先停止再删除", "workstationBusy")
            # Events hold the user's words, replies and approval arguments: they go too. Only the
            # deletion notice stays, so other devices know to refresh.
            for table, column in (("approvals", "workstation"), ("tasks", "workstation"),
                                  ("events", "workstation"), ("workstations", "id")):
                db.execute(f"DELETE FROM {table} WHERE {column}=?", (ident,))
            self._event(db, account, ident, None, "workstation.deleted", {})

    # -- messages and tasks ---------------------------------------------------------------

    def send(self, account, workstation, request, text, steer=False):
        """Queue a message. With steer, a running task picks it up; if it can't, it stays queued."""
        try:
            request = str(uuid.UUID(str(request)))
        except ValueError:
            raise Invalid("请求编号无效") from None
        text = clean(text, 20000, "消息")
        with self.write() as db:
            row = self._owned(db, account, workstation)
            if row["archived"]:
                raise Conflict("工作台已归档", "workstationGone")
            prev = db.execute("SELECT id,text FROM tasks WHERE workstation=? AND request=?",
                              (workstation, request)).fetchone()
            if prev:
                if prev["text"] != text:
                    raise Conflict("请求编号已被其他消息使用")
                return {"id": prev["id"], "duplicate": True}
            if db.execute("SELECT count(*) FROM tasks WHERE workstation=? AND status IN ('queued','running','stopping')",
                          (workstation,)).fetchone()[0] >= MAX_OPEN_TASKS:
                raise Conflict("待执行的消息已满", "queueFull")
            ident = str(uuid.uuid4())
            db.execute("INSERT INTO tasks(id,workstation,request,text,steer,status,created) VALUES(?,?,?,?,?,'queued',?)",
                       (ident, workstation, request, text, 1 if steer else 0, now()))
            self._event(db, account, workstation, ident, "task.queued", {"text": text, "steer": bool(steer)})
        return {"id": ident, "duplicate": False}

    def stop(self, account, task):
        with self.write() as db:
            row = db.execute("""SELECT t.*, w.account FROM tasks t JOIN workstations w ON w.id=t.workstation
                WHERE t.id=? AND w.account=?""", (task, account)).fetchone()
            if not row:
                raise NotFound("任务不存在", "taskGone")
            if row["status"] in FINISHED or row["status"] == "stopping":
                return {"status": row["status"]}
            self._reject_pending(db, account, row["workstation"], task, "stopped")
            if row["status"] == "queued":
                db.execute("UPDATE tasks SET status='stopped',finished=?,reply=? WHERE id=?",
                           (now(), "已取消，任务未开始。", task))
                self._event(db, account, row["workstation"], task, "task.stopped",
                            {"started": False, "kept": [], "external": []})
                return {"status": "stopped"}
            # Running: only the runner can say it has actually stopped.
            db.execute("UPDATE tasks SET status='stopping' WHERE id=?", (task,))
            self._event(db, account, row["workstation"], task, "task.stop_requested", {})
            return {"status": "stopping"}

    def tasks(self, account, workstation, before=None, limit=50):
        limit = max(1, min(int(limit), 200))
        with self.db() as db:
            self._owned(db, account, workstation)
            query = "SELECT id,text,steer,status,created,started,finished,reply,outcome,merged_into FROM tasks WHERE workstation=?"
            params = [workstation]
            if before is not None:
                query += " AND rowid < (SELECT rowid FROM tasks WHERE id=?)"
                params.append(before)
            rows = db.execute(query + " ORDER BY rowid DESC LIMIT ?", (*params, limit)).fetchall()
        return [task_view(r) for r in rows]

    # -- approvals ------------------------------------------------------------------------

    def decide(self, account, device, approval, verdict):
        if verdict not in VERDICTS:
            raise Invalid("回应无效")
        with self.write() as db:
            self._expire(db)
            row = db.execute("""SELECT a.*, w.account FROM approvals a JOIN workstations w ON w.id=a.workstation
                WHERE a.id=? AND w.account=?""", (approval, account)).fetchone()
            if not row:
                raise NotFound("审批不存在", "approvalGone")
            if row["status"] != "pending":
                # First answer wins; a late one learns what happened instead of overwriting it.
                return {"status": row["status"], "first": False}
            if verdict == "always" and not row["allow_always"]:
                raise Invalid("这项操作只能逐次批准", "approveEachTime")
            status = {"approve": "approved", "always": "always", "reject": "rejected"}[verdict]
            db.execute("UPDATE approvals SET status=?,device=? WHERE id=?", (status, device, approval))
            self._event(db, account, row["workstation"], row["task"], "approval.decided",
                        {"approval": approval, "status": status})
            return {"status": status, "first": True}

    def pending_approvals(self, account, workstation=None):
        with self.write() as db:
            self._expire(db)
            query = """SELECT a.id,a.task,a.workstation,a.tool,a.summary,a.detail,a.allow_always,a.created,a.expires
                FROM approvals a JOIN workstations w ON w.id=a.workstation WHERE w.account=? AND a.status='pending'"""
            params = [account]
            if workstation:
                query += " AND a.workstation=?"
                params.append(workstation)
            return [dict(r, detail=json.loads(r["detail"]), allow_always=bool(r["allow_always"]))
                    for r in db.execute(query + " ORDER BY a.created", params)]

    def _expire(self, db):
        for row in db.execute("""SELECT a.id,a.task,a.workstation,w.account FROM approvals a
            JOIN workstations w ON w.id=a.workstation WHERE a.status='pending' AND a.expires<=?""", (now(),)).fetchall():
            db.execute("UPDATE approvals SET status='expired' WHERE id=?", (row["id"],))
            self._event(db, row["account"], row["workstation"], row["task"], "approval.decided",
                        {"approval": row["id"], "status": "expired"})

    def expire_approvals(self):
        with self.write() as db:
            self._expire(db)

    def _reject_pending(self, db, account, workstation, task, why):
        for row in db.execute("SELECT id FROM approvals WHERE task=? AND status='pending'", (task,)).fetchall():
            db.execute("UPDATE approvals SET status=? WHERE id=?", (why, row["id"]))
            self._event(db, account, workstation, task, "approval.decided", {"approval": row["id"], "status": why})

    # -- events ---------------------------------------------------------------------------

    def _event(self, db, account, workstation, task, kind, data):
        db.execute("INSERT INTO events(account,workstation,task,kind,data,created) VALUES(?,?,?,?,?,?)",
                   (account, workstation, task, kind, json.dumps(data, ensure_ascii=False), now()))

    def events(self, account, after=0, workstation=None, limit=200):
        limit = max(1, min(int(limit), 500))
        with self.db() as db:
            if workstation:
                self._owned(db, account, workstation)
            query = "SELECT seq,workstation,task,kind,data,created FROM events WHERE account=? AND seq>?"
            params = [account, int(after)]
            if workstation:
                query += " AND workstation=?"
                params.append(workstation)
            rows = db.execute(query + " ORDER BY seq LIMIT ?", (*params, limit)).fetchall()
        return [dict(r, data=json.loads(r["data"])) for r in rows]

    def events_page(self, account, workstation, before=None, limit=500):
        """The newest events of one workstation, oldest first (a chat opens on its latest history),
        and the cursor to follow from. Both come from one snapshot: an event committed between two
        reads would be neither in the page nor after the cursor."""
        limit = max(1, min(int(limit), 1000))
        with self.db() as db:
            db.execute("BEGIN")
            try:
                self._owned(db, account, workstation)
                query = "SELECT seq,workstation,task,kind,data,created FROM events WHERE account=? AND workstation=?"
                params = [account, workstation]
                if before is not None:
                    query += " AND seq<?"
                    params.append(int(before))
                rows = db.execute(query + " ORDER BY seq DESC LIMIT ?", (*params, limit)).fetchall()
                cursor = db.execute("SELECT coalesce(max(seq),0) FROM events WHERE account=?", (account,)).fetchone()[0]
            finally:
                db.execute("ROLLBACK")
        return [dict(r, data=json.loads(r["data"])) for r in reversed(rows)], cursor

    def latest_seq(self, account):
        with self.db() as db:
            return db.execute("SELECT coalesce(max(seq),0) FROM events WHERE account=?", (account,)).fetchone()[0]

    # -- runner side ----------------------------------------------------------------------

    def issue_runner(self, workstation):
        """Fresh runner credential. The previous runner of this workstation stops being accepted."""
        token = secrets.token_urlsafe(32)
        with self.write() as db:
            if not db.execute("UPDATE workstations SET runner=? WHERE id=?", (digest(token), workstation)).rowcount:
                raise NotFound("工作台不存在", "workstationGone")
        return token

    def runner(self, token):
        if not isinstance(token, str) or not 16 <= len(token) <= 128:
            return None
        with self.db() as db:
            row = db.execute("SELECT id,account,permission,local_copy FROM workstations WHERE runner=? AND archived=0",
                             (digest(token),)).fetchone()
        return dict(row) if row else None

    def claim(self, workstation, token):
        """Next task for the runner, oldest first. A task cut off by a restart comes back first, resumed.

        The credential is checked again inside the transaction: a long poll opened by a runner that
        has since been replaced must not take a task the new runner is waiting for.
        """
        with self.write() as db:
            ws = db.execute("SELECT account,permission,local_copy FROM workstations WHERE id=? AND runner=? AND archived=0",
                            (workstation, digest(token or ""))).fetchone()
            if not ws:
                raise Revoked()
            # A runner claims only when idle, and a replaced runner's tasks are recovered before a
            # new one is issued. So a task still held here is this runner's own, and it is not
            # working on it: the reply to its claim was lost, or its finish never landed.
            held = db.execute("SELECT * FROM tasks WHERE workstation=? AND status IN ('running','stopping') ORDER BY rowid LIMIT 1",
                              (workstation,)).fetchone()
            if held and held["status"] == "running":
                # Hand it over again. A checkpoint means the runner had already started on it; an
                # approval still open from that attempt has no one waiting for it.
                self._reject_pending(db, ws["account"], workstation, held["id"], "rejected")
                return self._handout(ws, held, bool(held["resumed"]) or held["checkpoint"] is not None)
            if held:
                self._stopped_without_runner(db, ws["account"], workstation, held["id"], "已停止。", restart=False)
            row = db.execute("""SELECT * FROM tasks WHERE workstation=? AND status='queued'
                ORDER BY resumed DESC, rowid LIMIT 1""", (workstation,)).fetchone()
            if not row:
                return None
            db.execute("UPDATE tasks SET status='running',started=coalesce(started,?) WHERE id=?", (now(), row["id"]))
            self._event(db, ws["account"], workstation, row["id"], "task.started", {"resumed": bool(row["resumed"])})
            return self._handout(ws, row, bool(row["resumed"]))

    @staticmethod
    def _handout(ws, row, resumed):
        return {"id": row["id"], "text": row["text"], "permission": ws["permission"],
                "resumed": resumed, "localCopy": bool(ws["local_copy"]),
                "checkpoint": json.loads(row["checkpoint"]) if row["checkpoint"] else None}

    def _stopped_without_runner(self, db, account, workstation, task, reply, restart=True):
        """A stop was requested and nothing is left running that could still act: it is stopped."""
        self._reject_pending(db, account, workstation, task, "stopped")
        db.execute("UPDATE tasks SET status='stopped',finished=?,reply=? WHERE id=?", (now(), reply, task))
        self._event(db, account, workstation, task, "task.stopped",
                    {"started": True, "kept": [], "external": [], "restart": restart})

    def _running(self, db, workstation, task):
        row = db.execute("""SELECT t.status, w.account FROM tasks t JOIN workstations w ON w.id=t.workstation
            WHERE t.id=? AND t.workstation=?""", (task, workstation)).fetchone()
        if not row:
            raise NotFound("任务不存在", "taskGone")
        if row["status"] not in ("running", "stopping"):
            raise Conflict("任务不在执行中", "taskNotRunning")
        return row

    def control(self, workstation, task):
        """What the runner must act on now: a stop request, and steering messages not yet taken."""
        with self.db() as db:
            row = self._running(db, workstation, task)
            steers = db.execute("""SELECT id,text FROM tasks WHERE workstation=? AND status='queued' AND steer=1
                ORDER BY rowid""", (workstation,)).fetchall()
        return {"stop": row["status"] == "stopping", "steers": [dict(r) for r in steers]}

    def take_steer(self, workstation, task, steer):
        with self.write() as db:
            row = self._running(db, workstation, task)
            if row["status"] == "stopping":
                raise Conflict("任务正在停止", "taskStopping")
            if not db.execute("""UPDATE tasks SET status='done',merged_into=?,finished=?,reply=''
                WHERE id=? AND workstation=? AND status='queued' AND steer=1""",
                              (task, now(), steer, workstation)).rowcount:
                raise NotFound("插话不存在或已被处理")
            self._event(db, row["account"], workstation, task, "task.steered", {"message": steer})

    def progress(self, workstation, task, data):
        payload = json.dumps(data, ensure_ascii=False)
        if len(payload) > 64000:
            raise Invalid("进度内容过大")
        with self.write() as db:
            row = self._running(db, workstation, task)
            self._event(db, row["account"], workstation, task, "task.progress", data)

    def checkpoint(self, workstation, task, data):
        payload = json.dumps(data, ensure_ascii=False)
        if len(payload) > 2_000_000:
            raise Invalid("检查点过大")
        with self.write() as db:
            self._running(db, workstation, task)
            db.execute("UPDATE tasks SET checkpoint=? WHERE id=?", (payload, task))

    def request_approval(self, workstation, task, tool, summary, detail, allow_always, ttl=APPROVAL_TTL, call=None):
        """With `call` (the agent's tool call id), a retried request returns the approval it already made."""
        ttl = max(30, min(int(ttl), 24 * 3600))
        if call is not None:
            call = clean(call, 200, "工具调用编号")
        with self.write() as db:
            row = self._running(db, workstation, task)
            if call is not None:
                prev = db.execute("SELECT id,expires FROM approvals WHERE task=? AND call=?", (task, call)).fetchone()
                if prev:
                    return {"id": prev["id"], "expires": prev["expires"]}
            if row["status"] == "stopping":
                raise Conflict("任务正在停止", "taskStopping")
            ident = str(uuid.uuid4())
            db.execute("""INSERT INTO approvals(id,task,workstation,tool,summary,detail,allow_always,status,created,expires,call)
                VALUES(?,?,?,?,?,?,?,'pending',?,?,?)""",
                       (ident, task, workstation, clean(tool, 200, "工具名"), clean(summary, 2000, "说明"),
                        json.dumps(detail, ensure_ascii=False), 1 if allow_always else 0, now(), now() + ttl, call))
            self._event(db, row["account"], workstation, task, "approval.requested",
                        {"approval": ident, "tool": tool, "summary": summary, "detail": detail,
                         "allowAlways": bool(allow_always), "expires": now() + ttl})
        return {"id": ident, "expires": now() + ttl}

    def approval_status(self, workstation, approval):
        with self.write() as db:
            self._expire(db)
            row = db.execute("SELECT status FROM approvals WHERE id=? AND workstation=?",
                             (approval, workstation)).fetchone()
        if not row:
            raise NotFound("审批不存在", "approvalGone")
        return row["status"]

    def finish(self, workstation, task, status, reply="", kept=(), external=()):
        if status not in FINISHED:
            raise Invalid("结束状态无效")
        outcome = {"kept": list(kept)[:200], "external": list(external)[:200]}
        with self.write() as db:
            row = self._running(db, workstation, task)
            if row["status"] == "stopping" and status == "done":
                status = "stopped"
            self._reject_pending(db, row["account"], workstation, task, "stopped" if status == "stopped" else "rejected")
            db.execute("UPDATE tasks SET status=?,finished=?,reply=?,outcome=?,checkpoint=NULL WHERE id=?",
                       (status, now(), clean(reply, 50000, "回复", allow_empty=True),
                        json.dumps(outcome, ensure_ascii=False), task))
            self._event(db, row["account"], workstation, task, "task." + status,
                        {"reply": reply, **outcome, "started": True})

    def recover(self, workstation=None):
        """The runner is gone (server restart, or the scheduler saw it exit).

        Running tasks go back to the queue and resume from their checkpoint; stopping ones count
        as stopped, since nothing is left running that could still act.
        """
        query = """SELECT t.id,t.workstation,t.status,w.account FROM tasks t
                JOIN workstations w ON w.id=t.workstation WHERE t.status IN ('running','stopping')"""
        params = ()
        if workstation:
            query += " AND t.workstation=?"
            params = (workstation,)
        with self.write() as db:
            for row in db.execute(query, params).fetchall():
                if row["status"] == "stopping":
                    self._stopped_without_runner(db, row["account"], row["workstation"], row["id"],
                                                 "执行进程退出时任务正在停止，已按停止处理。")
                else:
                    self._reject_pending(db, row["account"], row["workstation"], row["id"], "rejected")
                    db.execute("UPDATE tasks SET status='queued',resumed=1 WHERE id=?", (row["id"],))
                    self._event(db, row["account"], row["workstation"], row["id"], "task.requeued", {"restart": True})

    def runnable(self):
        """Workstations that have work and therefore need a runner."""
        with self.db() as db:
            return [r[0] for r in db.execute("""SELECT DISTINCT t.workstation FROM tasks t
                JOIN workstations w ON w.id=t.workstation
                WHERE w.archived=0 AND t.status IN ('queued','running','stopping')""")]

    # -- usage ----------------------------------------------------------------------------

    def record_usage(self, account, model, prompt, completion):
        day = time.strftime("%Y-%m-%d", time.gmtime())
        with self.write() as db:
            db.execute("""INSERT INTO usage VALUES(?,?,?,?,?) ON CONFLICT(account,day,model)
                DO UPDATE SET input=input+excluded.input, output=output+excluded.output""",
                       (account, day, model, int(prompt), int(completion)))

    def used_today(self, account):
        day = time.strftime("%Y-%m-%d", time.gmtime())
        with self.db() as db:
            row = db.execute("SELECT coalesce(sum(input+output),0) FROM usage WHERE account=? AND day=?",
                             (account, day)).fetchone()
        return row[0]


def clean(value, limit, label, allow_empty=False):
    if not isinstance(value, str):
        raise Invalid(label + "无效")
    value = value.strip()
    if (not value and not allow_empty) or len(value) > limit:
        raise Invalid(label + "为空或过长", "badText")
    return value


def task_view(row):
    view = dict(row)
    view["steer"] = bool(view["steer"])
    view["outcome"] = json.loads(view["outcome"]) if view.get("outcome") else None
    return view
