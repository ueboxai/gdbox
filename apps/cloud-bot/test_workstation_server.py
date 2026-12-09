"""Workstation server: auth, isolation, tasks, approvals, stop, steering, recovery, proxy, scheduler.

python -B -m unittest discover -s apps/cloud-bot -p test_workstation_server.py -v
"""
import contextlib
import io
import json
import os
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import api
import model_proxy
import repos
import scheduler
import store


def call(base, method, path, token=None, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=40) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as err:
        raw = err.read()
        return err.code, json.loads(raw) if raw else None


class ServerCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.store = store.Store(Path(self.dir.name) / "server.sqlite3")
        self.server = api.Server(("127.0.0.1", 0), self.store)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.dir.cleanup()

    def user(self, name="a"):
        account, invite = self.store.add_account(name)
        status, device = call(self.base, "POST", "/v1/login", body={"invite": invite, "name": name + "-pc"})
        self.assertEqual(status, 200)
        return account, device["token"]

    def workstation(self, token, name="项目 A", permission="ask"):
        status, ws = call(self.base, "POST", "/v1/workstations", token, {"name": name, "permission": permission})
        self.assertEqual(status, 201)
        return ws["id"]

    def message(self, token, ws, text, steer=False, request=None):
        return call(self.base, "POST", f"/v1/workstations/{ws}/messages", token,
                    {"request": request or str(uuid.uuid4()), "text": text, "steer": steer})

    def runner(self, ws):
        return self.store.issue_runner(ws)

    def claim(self, runner):
        status, body = call(self.base, "POST", "/runner/claim", runner)
        self.assertEqual(status, 200)
        return body["task"]

    def kinds(self, token, after=0):
        return [e["kind"] for e in call(self.base, "GET", f"/v1/events?after={after}", token)[1]["events"]]


class Auth(ServerCase):
    def test_invite_is_single_use_and_pairing_code_too(self):
        account, invite = self.store.add_account("a")
        self.assertEqual(call(self.base, "POST", "/v1/login", body={"invite": invite, "name": "pc"})[0], 200)
        self.assertEqual(call(self.base, "POST", "/v1/login", body={"invite": invite, "name": "pc"})[0], 400)
        _, token = self.user("b")
        status, pairing = call(self.base, "POST", "/v1/pairings", token)
        self.assertEqual(status, 200)
        status, phone = call(self.base, "POST", "/v1/pair", body={"code": pairing["code"], "name": "phone"})
        self.assertEqual(status, 200)
        self.assertEqual(call(self.base, "POST", "/v1/pair", body={"code": pairing["code"], "name": "phone2"})[0], 400)
        names = [d["name"] for d in call(self.base, "GET", "/v1/devices", phone["token"])[1]["devices"]]
        self.assertEqual(names, ["b-pc", "phone"])

    def test_revoked_device_is_cut_off_including_an_open_long_poll(self):
        _, token = self.user()
        status, pairing = call(self.base, "POST", "/v1/pairings", token)
        _, phone = call(self.base, "POST", "/v1/pair", body={"code": pairing["code"], "name": "phone"})
        cursor = call(self.base, "GET", "/v1/events", phone["token"])[1]["cursor"]
        result = {}

        def poll():
            result["status"] = call(self.base, "GET", f"/v1/events?after={cursor}&wait=20", phone["token"])[0]

        waiter = threading.Thread(target=poll)
        started = time.monotonic()
        waiter.start()
        time.sleep(0.5)
        self.assertEqual(call(self.base, "DELETE", "/v1/devices/" + phone["device"], token)[0], 204)
        waiter.join(10)
        self.assertEqual(result.get("status"), 401)
        self.assertLess(time.monotonic() - started, 8)
        self.assertEqual(call(self.base, "GET", "/v1/me", phone["token"])[0], 401)

    def test_an_open_poll_that_wakes_to_events_after_revocation_gets_none(self):
        account, token = self.user()
        status, pairing = call(self.base, "POST", "/v1/pairings", token)
        _, phone = call(self.base, "POST", "/v1/pair", body={"code": pairing["code"], "name": "phone"})
        ws = self.workstation(token)
        cursor = call(self.base, "GET", "/v1/events", phone["token"])[1]["cursor"]
        result = {}

        def poll():
            result["status"] = call(self.base, "GET", f"/v1/events?after={cursor}&wait=20", phone["token"])[0]

        waiter = threading.Thread(target=poll)
        waiter.start()
        time.sleep(0.5)
        # The poll wakes to an event and a revocation committed together.
        with self.store.write() as db:
            db.execute("UPDATE devices SET revoked=1 WHERE id=?", (phone["device"],))
            self.store._event(db, account, ws, None, "workstation.updated", {"name": "x"})
        waiter.join(10)
        self.assertEqual(result.get("status"), 401)

    def test_another_account_sees_nothing(self):
        _, alice = self.user("alice")
        _, bob = self.user("bob")
        ws = self.workstation(alice)
        _, sent = self.message(alice, ws, "做一个跳跃小游戏")
        for method, path, body in (("GET", f"/v1/workstations/{ws}", None),
                                   ("GET", f"/v1/workstations/{ws}/tasks", None),
                                   ("PATCH", f"/v1/workstations/{ws}", {"name": "x"}),
                                   ("DELETE", f"/v1/workstations/{ws}", None),
                                   ("POST", f"/v1/workstations/{ws}/messages", {"request": str(uuid.uuid4()), "text": "hi"}),
                                   ("POST", f"/v1/tasks/{sent['id']}/stop", None),
                                   ("GET", f"/v1/events?workstation={ws}", None)):
            self.assertEqual(call(self.base, method, path, bob, body)[0], 404, path)
        self.assertEqual(call(self.base, "GET", "/v1/workstations", bob)[1]["workstations"], [])
        self.assertEqual(call(self.base, "GET", "/v1/events", bob)[1]["events"], [])
        self.assertEqual(call(self.base, "GET", "/v1/workstations", "not-a-token-at-all-xx")[0], 401)

    def test_runner_token_only_reaches_its_own_workstation(self):
        _, alice = self.user("alice")
        mine, other = self.workstation(alice, "A"), self.workstation(alice, "B")
        _, sent = self.message(alice, other, "hi")
        runner = self.runner(mine)
        self.assertIsNone(self.claim(runner))
        self.assertEqual(call(self.base, "GET", f"/runner/tasks/{sent['id']}/control", runner)[0], 404)
        self.assertEqual(call(self.base, "GET", "/v1/workstations", runner)[0], 401)
        self.runner(mine)
        self.assertEqual(call(self.base, "POST", "/runner/claim", runner)[0], 401, "reissue retires the old runner")

    def test_an_open_claim_of_a_replaced_runner_takes_nothing(self):
        _, alice = self.user("alice")
        ws = self.workstation(alice)
        old = self.runner(ws)
        result = {}

        def poll():
            result["status"] = call(self.base, "POST", "/runner/claim?wait=10", old)[0]

        waiter = threading.Thread(target=poll)
        waiter.start()
        time.sleep(0.5)
        new = self.runner(ws)
        _, sent = self.message(alice, ws, "做一个跳跃小游戏")
        waiter.join(15)
        self.assertEqual(result.get("status"), 401)
        self.assertEqual(self.claim(new)["id"], sent["id"], "the new runner gets the task")


class Plumbing(ServerCase):
    def test_an_unread_request_body_does_not_spill_into_the_next_request(self):
        import http.client
        _, alice = self.user("alice")
        runner = self.runner(self.workstation(alice))
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=10)
        try:
            conn.request("POST", "/runner/claim", body=b"{}",
                         headers={"Authorization": "Bearer " + runner, "Content-Type": "application/json"})
            first = conn.getresponse()
            first.read()
            self.assertEqual(first.status, 200)
            conn.request("GET", "/health")
            second = conn.getresponse()
            second.read()
            self.assertEqual(second.status, 200)
        finally:
            conn.close()

    def test_a_write_that_changes_nothing_wakes_no_one(self):
        woken = []
        original = self.store.changed.notify_all
        self.store.changed.notify_all = lambda: (woken.append(1), original())
        account, _ = self.store.add_account("a")
        ws = self.store.create_workstation(account, "w")["id"]
        token = self.store.issue_runner(ws)
        woken.clear()
        self.assertIsNone(self.store.claim(ws, token))
        self.assertEqual(woken, [])
        self.store.send(account, ws, str(uuid.uuid4()), "go")
        self.assertEqual(len(woken), 1)


class Tasks(ServerCase):
    def test_resent_message_is_one_task(self):
        _, token = self.user()
        ws = self.workstation(token)
        request = str(uuid.uuid4())
        first = self.message(token, ws, "检查一下", request=request)
        again = self.message(token, ws, "检查一下", request=request)
        self.assertEqual((first[0], again[0]), (202, 200))
        self.assertEqual(first[1]["id"], again[1]["id"])
        self.assertEqual(self.message(token, ws, "别的", request=request)[0], 409)
        self.assertEqual(len(call(self.base, "GET", f"/v1/workstations/{ws}/tasks", token)[1]["tasks"]), 1)

    def test_full_run_with_progress_approval_and_finish(self):
        _, token = self.user()
        ws = self.workstation(token)
        cursor = call(self.base, "GET", "/v1/events", token)[1]["cursor"]
        _, sent = self.message(token, ws, "发布试玩")
        runner = self.runner(ws)
        task = self.claim(runner)
        self.assertEqual((task["id"], task["permission"], task["resumed"]), (sent["id"], "ask", False))
        self.assertEqual(self.claim(runner)["id"], task["id"], "one task at a time; a repeated claim gets the same one")
        self.assertEqual(call(self.base, "POST", f"/runner/tasks/{task['id']}/progress", runner,
                              {"data": {"step": "godot_check", "ok": True}})[0], 204)
        status, approval = call(self.base, "POST", f"/runner/tasks/{task['id']}/approvals", runner,
                                {"tool": "publish_web", "summary": "公开发布试玩", "detail": {"url": "x"}})
        self.assertEqual(status, 201)
        self.assertEqual(call(self.base, "GET", "/v1/workstations/" + ws, token)[1]["state"], "awaiting_approval")
        pending = call(self.base, "GET", "/v1/approvals", token)[1]["approvals"]
        self.assertEqual([a["id"] for a in pending], [approval["id"]])
        self.assertEqual(call(self.base, "POST", f"/v1/approvals/{approval['id']}", token, {"verdict": "always"})[0], 400,
                         "allowAlways was not offered")
        self.assertEqual(call(self.base, "POST", f"/v1/approvals/{approval['id']}", token, {"verdict": "approve"})[1],
                         {"status": "approved", "first": True})
        self.assertEqual(call(self.base, "POST", f"/v1/approvals/{approval['id']}", token, {"verdict": "reject"})[1],
                         {"status": "approved", "first": False}, "a late answer does not overwrite the first")
        self.assertEqual(call(self.base, "GET", f"/runner/approvals/{approval['id']}", runner)[1]["status"], "approved")
        self.assertEqual(call(self.base, "POST", f"/runner/tasks/{task['id']}/finish", runner,
                              {"status": "done", "reply": "已发布", "kept": ["abc123"], "external": ["试玩 v3"]})[0], 204)
        self.assertEqual(self.kinds(token, cursor), ["task.queued", "task.started", "task.progress",
                                                     "approval.requested", "approval.decided", "task.done"])
        done = call(self.base, "GET", f"/v1/workstations/{ws}/tasks", token)[1]["tasks"][0]
        self.assertEqual((done["status"], done["outcome"]), ("done", {"kept": ["abc123"], "external": ["试玩 v3"]}))
        self.assertEqual(call(self.base, "POST", f"/runner/tasks/{task['id']}/progress", runner, {"data": {}})[0], 409)

    def test_unanswered_approval_expires_as_a_rejection(self):
        account, token = self.user()
        ws = self.workstation(token)
        self.message(token, ws, "删掉旧关卡")
        runner = self.runner(ws)
        task = self.claim(runner)
        approval = self.store.request_approval(ws, task["id"], "delete", "删除 3 个文件", {}, False, ttl=30)
        with self.store.write() as db:
            db.execute("UPDATE approvals SET expires=? WHERE id=?", (store.now() - 1, approval["id"]))
        self.assertEqual(call(self.base, "GET", f"/runner/approvals/{approval['id']}", runner)[1]["status"], "expired")
        self.assertEqual(call(self.base, "POST", f"/v1/approvals/{approval['id']}", token, {"verdict": "approve"})[1],
                         {"status": "expired", "first": False})

    def test_latest_page_and_cursor_for_opening_a_chat(self):
        _, token = self.user()
        ws = self.workstation(token)
        other = self.workstation(token, "B")
        for i in range(5):
            self.message(token, ws, f"m{i}")
        self.message(token, other, "x")
        status, page = call(self.base, "GET", f"/v1/events?workstation={ws}&latest=1&limit=3", token)
        self.assertEqual(status, 200)
        self.assertEqual([e["data"]["text"] for e in page["events"]], ["m2", "m3", "m4"])
        self.assertEqual(page["cursor"], call(self.base, "GET", "/v1/events?latest=1", token)[1]["cursor"])
        older = call(self.base, "GET", f"/v1/events?workstation={ws}&before={page['events'][0]['seq']}&limit=10", token)[1]
        self.assertEqual([e["kind"] for e in older["events"]], ["workstation.created", "task.queued", "task.queued"])
        _, bob = self.user("bob")
        self.assertEqual(call(self.base, "GET", f"/v1/events?workstation={ws}&latest=1", bob)[0], 404)

    def test_an_event_committed_while_a_chat_opens_is_not_lost(self):
        account, token = self.user()
        ws = self.workstation(token)
        self.message(token, ws, "m0")
        real_db, injected = self.store.db, []
        test = self

        class Conn:
            def __init__(self, conn):
                self.conn = conn

            def __getattr__(self, name):
                return getattr(self.conn, name)

            def execute(self, sql, *args):
                result = self.conn.execute(sql, *args)
                if "ORDER BY seq DESC" in sql and not injected:
                    injected.append(1)
                    # Another writer commits right after the page was read.
                    test.store.send(account, ws, str(uuid.uuid4()), "m1")
                return result

        @contextlib.contextmanager
        def db():
            with real_db() as conn:
                yield Conn(conn)

        self.store.db = db
        try:
            page = call(self.base, "GET", f"/v1/events?workstation={ws}&latest=1", token)[1]
        finally:
            self.store.db = real_db
        self.assertEqual(injected, [1])
        later = call(self.base, "GET", f"/v1/events?after={page['cursor']}", token)[1]["events"]
        texts = [e["data"].get("text") for e in page["events"] + later]
        self.assertEqual(texts.count("m1"), 1)

    def test_a_retried_approval_request_is_the_same_approval(self):
        _, token = self.user()
        ws = self.workstation(token)
        self.message(token, ws, "删掉旧关卡")
        runner = self.runner(ws)
        task = self.claim(runner)
        cursor = call(self.base, "GET", "/v1/events", token)[1]["cursor"]
        path = f"/runner/tasks/{task['id']}/approvals"
        body = {"tool": "delete", "summary": "删除 3 个文件", "detail": {}, "call": "call_1"}
        first = call(self.base, "POST", path, runner, body)
        self.assertEqual(first[0], 201)
        self.assertEqual(call(self.base, "POST", path, runner, body), first)
        other = call(self.base, "POST", path, runner, {**body, "call": "call_2"})[1]
        self.assertNotEqual(other["id"], first[1]["id"])
        plain = {k: v for k, v in body.items() if k != "call"}
        ids = {call(self.base, "POST", path, runner, plain)[1]["id"] for _ in range(2)}
        self.assertEqual(len(ids), 2, "without a call id every request is a new approval")
        self.assertEqual(self.kinds(token, cursor), ["approval.requested"] * 4)
        self.assertEqual(call(self.base, "POST", path, runner, {**body, "call": "x" * 201})[0], 400)

    def test_an_existing_database_gains_the_approval_call_column(self):
        path = Path(self.dir.name) / "old.sqlite3"
        old = sqlite3.connect(path)
        old.executescript(store.SCHEMA)
        old.execute("INSERT INTO approvals VALUES('a1','t','w','tool','s','{}',0,'pending',1,2,NULL)")
        old.commit()
        old.close()
        store.Store(path)
        with store.Store(path).db() as db:
            row = db.execute("SELECT id,call FROM approvals").fetchone()
        self.assertEqual((row["id"], row["call"]), ("a1", None))

    def test_long_poll_wakes_on_new_event(self):
        _, token = self.user()
        ws = self.workstation(token)
        cursor = call(self.base, "GET", "/v1/events", token)[1]["cursor"]
        threading.Timer(0.5, lambda: self.message(token, ws, "hi")).start()
        started = time.monotonic()
        events = call(self.base, "GET", f"/v1/events?after={cursor}&wait=20", token)[1]["events"]
        self.assertEqual([e["kind"] for e in events], ["task.queued"])
        self.assertLess(time.monotonic() - started, 5)


class StopAndSteer(ServerCase):
    def test_stop_before_start_cancels_at_once(self):
        _, token = self.user()
        ws = self.workstation(token)
        _, sent = self.message(token, ws, "hi")
        self.assertEqual(call(self.base, "POST", f"/v1/tasks/{sent['id']}/stop", token)[1], {"status": "stopped"})
        self.assertIsNone(self.claim(self.runner(ws)))

    def test_running_task_is_only_stopped_once_the_runner_confirms(self):
        _, token = self.user()
        ws = self.workstation(token)
        _, sent = self.message(token, ws, "做三关")
        runner = self.runner(ws)
        task = self.claim(runner)
        approval = self.store.request_approval(ws, task["id"], "shell", "运行命令", {}, True)
        self.assertEqual(call(self.base, "POST", f"/v1/tasks/{sent['id']}/stop", token)[1], {"status": "stopping"})
        self.assertEqual(call(self.base, "GET", f"/runner/approvals/{approval['id']}", runner)[1]["status"], "stopped")
        self.assertEqual(call(self.base, "GET", f"/runner/tasks/{task['id']}/control", runner)[1],
                         {"stop": True, "steers": []})
        task_row = call(self.base, "GET", f"/v1/workstations/{ws}/tasks", token)[1]["tasks"][0]
        self.assertEqual(task_row["status"], "stopping")
        call(self.base, "POST", f"/runner/tasks/{task['id']}/finish", runner,
             {"status": "done", "kept": ["c1"], "external": []})
        task_row = call(self.base, "GET", f"/v1/workstations/{ws}/tasks", token)[1]["tasks"][0]
        self.assertEqual((task_row["status"], task_row["outcome"]["kept"]), ("stopped", ["c1"]),
                         "a stop request turns a late 'done' into 'stopped'")

    def test_steer_is_taken_by_the_running_task_or_stays_queued(self):
        _, token = self.user()
        ws = self.workstation(token)
        self.message(token, ws, "做一个关卡")
        runner = self.runner(ws)
        task = self.claim(runner)
        _, steer = self.message(token, ws, "背景换成夜晚", steer=True)
        control = call(self.base, "GET", f"/runner/tasks/{task['id']}/control?wait=5", runner)[1]
        self.assertEqual([s["id"] for s in control["steers"]], [steer["id"]])
        self.assertEqual(call(self.base, "POST", f"/runner/tasks/{task['id']}/steers/{steer['id']}", runner)[0], 204)
        self.assertEqual(call(self.base, "POST", f"/runner/tasks/{task['id']}/steers/{steer['id']}", runner)[0], 404)
        _, late = self.message(token, ws, "再加一个敌人", steer=True)
        call(self.base, "POST", f"/runner/tasks/{task['id']}/finish", runner, {"status": "done"})
        nxt = self.claim(runner)
        self.assertEqual(nxt["id"], late["id"], "a steer the task never took runs as the next task")
        tasks = {t["id"]: t for t in call(self.base, "GET", f"/v1/workstations/{ws}/tasks", token)[1]["tasks"]}
        self.assertEqual(tasks[steer["id"]]["merged_into"], task["id"])


class Recovery(ServerCase):
    def test_lost_runner_resumes_from_checkpoint_first(self):
        _, token = self.user()
        ws = self.workstation(token)
        self.message(token, ws, "第一项")
        self.message(token, ws, "第二项")
        runner = self.runner(ws)
        task = self.claim(runner)
        call(self.base, "PUT", f"/runner/tasks/{task['id']}/checkpoint", runner, {"data": {"commit": "c7", "step": 4}})
        approval = self.store.request_approval(ws, task["id"], "shell", "x", {}, False)
        self.store.recover(ws)
        self.assertEqual(self.store.approval_status(ws, approval["id"]), "rejected")
        again = self.claim(self.runner(ws))
        self.assertEqual((again["id"], again["resumed"], again["checkpoint"]),
                         (task["id"], True, {"commit": "c7", "step": 4}))

    def test_stopping_task_counts_as_stopped_when_its_runner_is_gone(self):
        _, token = self.user()
        ws = self.workstation(token)
        _, sent = self.message(token, ws, "x")
        self.claim(self.runner(ws))
        call(self.base, "POST", f"/v1/tasks/{sent['id']}/stop", token)
        self.store.recover(ws)
        self.assertEqual(call(self.base, "GET", f"/v1/workstations/{ws}/tasks", token)[1]["tasks"][0]["status"], "stopped")

    def test_a_task_whose_claim_reply_was_lost_is_handed_out_again(self):
        _, token = self.user()
        ws = self.workstation(token)
        _, first = self.message(token, ws, "第一项")
        self.message(token, ws, "第二项")
        runner = self.runner(ws)
        cursor = call(self.base, "GET", "/v1/events", token)[1]["cursor"]
        self.claim(runner)
        again = self.claim(runner)
        self.assertEqual((again["id"], again["resumed"], again["checkpoint"]), (first["id"], False, None))
        self.assertEqual(self.kinds(token, cursor), ["task.started"], "handing it out again is not a new start")
        call(self.base, "PUT", f"/runner/tasks/{first['id']}/checkpoint", runner, {"data": {"chatId": "c1"}})
        approval = self.store.request_approval(ws, first["id"], "shell", "x", {}, False)
        again = self.claim(runner)
        self.assertEqual((again["id"], again["resumed"], again["checkpoint"]), (first["id"], True, {"chatId": "c1"}),
                         "once started, it comes back as resumed")
        self.assertEqual(self.store.approval_status(ws, approval["id"]), "rejected", "no one waits on that approval")

    def test_a_stopping_task_of_an_idle_runner_counts_as_stopped(self):
        _, token = self.user()
        ws = self.workstation(token)
        _, first = self.message(token, ws, "第一项")
        _, second = self.message(token, ws, "第二项")
        runner = self.runner(ws)
        self.claim(runner)
        call(self.base, "POST", f"/v1/tasks/{first['id']}/stop", token)
        self.assertEqual(self.claim(runner)["id"], second["id"])
        statuses = {t["id"]: t["status"] for t in call(self.base, "GET", f"/v1/workstations/{ws}/tasks", token)[1]["tasks"]}
        self.assertEqual(statuses[first["id"]], "stopped")


def git(cwd, *args, token=None, check=True):
    # No credential helper: on Windows, Git Credential Manager would pop up a login window
    # for every request the server refuses.
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never",
           "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "credential.helper", "GIT_CONFIG_VALUE_0": "",
           "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
    if token:
        env.update(GIT_CONFIG_COUNT="2", GIT_CONFIG_KEY_1="http.extraHeader",
                   GIT_CONFIG_VALUE_1="Authorization: Bearer " + token)
    # The server's hook messages are UTF-8, whatever this machine's locale is.
    out = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, encoding="utf-8", errors="replace")
    if check and out.returncode:
        raise AssertionError(out.stderr)
    return out


class GitHosting(ServerCase):
    def setUp(self):
        super().setUp()
        self.work = Path(self.dir.name) / "work"
        self.work.mkdir()

    def commit(self, repo, name, text="x"):
        (repo / name).write_text(text)
        git(repo, "add", "-A")
        git(repo, "commit", "-m", name)

    def test_device_owns_main_runner_owns_workstation(self):
        _, token = self.user()
        ws = self.workstation(token)
        url = f"{self.base}/git/{ws}.git"
        local = self.work / "local"
        git(self.work, "clone", url, str(local), token=token)
        git(local, "checkout", "-b", "main")
        self.commit(local, "project.godot")
        git(local, "push", "origin", "main", token=token)
        refused = git(local, "push", "origin", "main:workstation", token=token, check=False)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("工作台分支只由工作台提交", refused.stderr)

        runner = self.runner(ws)
        bot = self.work / "bot"
        git(self.work, "clone", url, str(bot), token=runner)
        git(bot, "checkout", "-b", "workstation")
        self.commit(bot, "level.tscn")
        git(bot, "push", "origin", "workstation", token=runner)
        # No local copy yet: the runner may fast-forward main itself.
        git(bot, "push", "origin", "workstation:main", token=runner)

        call(self.base, "PATCH", f"/v1/workstations/{ws}", token, {"localCopy": True})
        self.commit(bot, "enemy.gd")
        git(bot, "push", "origin", "workstation", token=runner)
        refused = git(bot, "push", "origin", "workstation:main", token=runner, check=False)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("本地副本", refused.stderr)
        self.assertEqual(call(self.base, "PATCH", f"/v1/workstations/{ws}", token, {"localCopy": False})[0], 400)

        git(local, "pull", "origin", "main", token=token)
        git(local, "fetch", "origin", token=token)
        merged = git(local, "merge", "--no-edit", "origin/workstation", token=token)
        self.assertEqual(merged.returncode, 0)
        self.assertTrue((local / "enemy.gd").is_file())

    def test_no_force_push_no_delete_and_no_access_for_others(self):
        _, token = self.user()
        ws = self.workstation(token)
        url = f"{self.base}/git/{ws}.git"
        local = self.work / "local"
        git(self.work, "clone", url, str(local), token=token)
        git(local, "checkout", "-b", "main")
        self.commit(local, "a")
        self.commit(local, "b")
        git(local, "push", "origin", "main", token=token)
        git(local, "reset", "--hard", "HEAD~1")
        self.commit(local, "c")
        self.assertNotEqual(git(local, "push", "--force", "origin", "main", token=token, check=False).returncode, 0)
        self.assertNotEqual(git(local, "push", "origin", ":main", token=token, check=False).returncode, 0)
        _, bob = self.user("bob")
        self.assertNotEqual(git(self.work, "clone", url, str(self.work / "bob"), token=bob, check=False).returncode, 0)
        self.assertNotEqual(git(self.work, "clone", url, str(self.work / "anon"), check=False).returncode, 0)
        other = self.workstation(token, "B")
        stranger = self.runner(other)
        self.assertNotEqual(git(self.work, "clone", url, str(self.work / "s"), token=stranger, check=False).returncode, 0)

    def test_claim_tells_the_runner_whether_main_is_its_to_move(self):
        _, token = self.user()
        ws = self.workstation(token)
        self.message(token, ws, "x")
        self.assertFalse(self.claim(self.runner(ws))["localCopy"])

    def test_hook_is_written_as_utf8_whatever_the_host_encoding(self):
        real_write, real_read = Path.write_text, Path.read_text

        # A host whose locale encoding is cp1252 cannot encode the hook's Chinese messages.
        def write_text(path, data, encoding=None, **kw):
            return real_write(path, data, encoding=encoding or "cp1252", **kw)

        def read_text(path, encoding=None, **kw):
            return real_read(path, encoding=encoding or "cp1252", **kw)

        with mock.patch.object(Path, "write_text", write_text), mock.patch.object(Path, "read_text", read_text):
            repo = repos.Repos(self.work / "repos").ensure(str(uuid.uuid4()))
        self.assertEqual((repo / "hooks" / "pre-receive").read_bytes().decode("utf-8"), repos.HOOK)


class FakeUpstream(BaseHTTPRequestHandler):
    seen = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        FakeUpstream.seen.append({"auth": self.headers.get("Authorization"), "body": body})
        if body.get("stream"):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            self.wfile.write(b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n')
            if body.get("long"):
                # Long enough that the proxy is still forwarding when the runner hangs up.
                self.wfile.flush()
                time.sleep(0.5)
                chunk = b'data: {"choices":[{"delta":{"content":"' + b"x" * 60000 + b'"}}]}\n\n'
                for _ in range(300):
                    self.wfile.write(chunk)
            self.wfile.write(b'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n')
            self.wfile.write(b"data: [DONE]\n\n")
            return
        payload = json.dumps({"choices": [{"message": {"content": "ok"}}], "pad": "x" * body.get("pad", 0),
                              "usage": {"prompt_tokens": 10, "completion_tokens": 5}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


class ModelProxy(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        state = Path(self.dir.name)
        self.store = store.Store(state / "server.sqlite3")
        self.upstream = ThreadingHTTPServer(("127.0.0.1", 0), FakeUpstream)
        threading.Thread(target=self.upstream.serve_forever, daemon=True).start()
        self.config = state / "models.json"
        self.configure(None)
        self.proxy = model_proxy.Server(("127.0.0.1", 0), self.store, self.config)
        threading.Thread(target=self.proxy.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.proxy.server_address[1]
        self.account, _ = self.store.add_account("a")
        ws = self.store.create_workstation(self.account, "A")["id"]
        self.token = self.store.issue_runner(ws)
        FakeUpstream.seen = []

    def configure(self, budget):
        self.config.write_text(json.dumps({"upstreams": [{
            "baseUrl": "http://127.0.0.1:%d/v1" % self.upstream.server_address[1],
            "apiKey": "upstream-secret", "models": ["m1"]}], "dailyTokenBudget": budget}))

    def tearDown(self):
        for server in (self.proxy, self.upstream):
            server.shutdown()
            server.server_close()
        self.dir.cleanup()

    def post(self, body, token=None):
        req = urllib.request.Request(self.base + "/v1/chat/completions", data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json",
                                              "Authorization": "Bearer " + (token or self.token)})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(req, timeout=20) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as err:
            return err.code, err.read()

    def test_key_is_swapped_and_usage_recorded(self):
        status, _ = self.post({"model": "m1", "messages": []})
        self.assertEqual(status, 200)
        self.assertEqual(FakeUpstream.seen[-1]["auth"], "Bearer upstream-secret")
        status, raw = self.post({"model": "m1", "messages": [], "stream": True})
        self.assertIn(b'"hi"', raw)
        self.assertTrue(FakeUpstream.seen[-1]["body"]["stream_options"]["include_usage"])
        self.assertEqual(self.store.used_today(self.account), 25)

    def hang_up(self, body, read):
        """Send a request, read `read` bytes of the reply (0: none) and drop the connection."""
        raw = json.dumps(body).encode()
        sock = socket.create_connection(self.proxy.server_address, timeout=10)
        sock.sendall(b"POST /v1/chat/completions HTTP/1.1\r\nHost: proxy\r\nContent-Type: application/json\r\n"
                     b"Authorization: Bearer " + self.token.encode() + b"\r\n"
                     b"Content-Length: " + str(len(raw)).encode() + b"\r\n\r\n" + raw)
        if read:
            sock.recv(read)
        sock.close()

    def billed(self, expected):
        deadline = time.monotonic() + 15
        while self.store.used_today(self.account) != expected and time.monotonic() < deadline:
            time.sleep(0.1)
        return self.store.used_today(self.account)

    def test_tokens_are_billed_when_the_runner_hangs_up_mid_stream(self):
        self.hang_up({"model": "m1", "messages": [], "stream": True, "long": True}, 1)
        self.assertEqual(self.billed(10), 10)

    def test_tokens_are_billed_when_the_runner_hangs_up_before_the_reply(self):
        self.hang_up({"model": "m1", "messages": [], "pad": 20_000_000}, 0)
        self.assertEqual(self.billed(15), 15)

    def test_unknown_caller_model_and_budget(self):
        self.assertEqual(self.post({"model": "m1", "messages": []}, token="x" * 40)[0], 401)
        self.assertEqual(self.post({"model": "nope", "messages": []})[0], 400)
        self.assertEqual(FakeUpstream.seen, [])
        self.configure(10)
        self.store.record_usage(self.account, "m1", 8, 2)
        status, raw = self.post({"model": "m1", "messages": []})
        self.assertEqual(status, 429)
        self.assertIn("10 / 10", json.loads(raw)["error"]["message"])

    def test_remote_upstream_must_be_https(self):
        self.config.write_text(json.dumps({"upstreams": [{"baseUrl": "http://example.com/v1", "models": ["m"]}]}))
        with self.assertRaises(model_proxy.ConfigError):
            model_proxy.load_config(self.config)


class FakeProcess:
    def __init__(self):
        self.code = None

    def poll(self):
        return self.code

    def terminate(self):
        self.code = -15


class Scheduling(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.store = store.Store(Path(self.dir.name) / "server.sqlite3")
        self.launched = []

    def tearDown(self):
        self.dir.cleanup()

    def popen(self, command, env, stdin):
        process = FakeProcess()
        self.launched.append((env, process))
        return process

    def test_runner_per_busy_workstation_with_backoff_after_a_crash(self):
        account, _ = self.store.add_account("a")
        busy = self.store.create_workstation(account, "busy")["id"]
        self.store.create_workstation(account, "idle")
        self.store.send(account, busy, str(uuid.uuid4()), "go")
        sched = scheduler.Scheduler(self.store, ["runner"], "http://api", "http://proxy", popen=self.popen)
        sched.tick()
        sched.tick()
        self.assertEqual(len(self.launched), 1)
        env, process = self.launched[0]
        self.assertEqual(env["GDBOX_WORKSTATION"], busy)
        self.assertEqual(self.store.runner(env["GDBOX_RUNNER_TOKEN"])["id"], busy)
        task = self.store.claim(busy, env["GDBOX_RUNNER_TOKEN"])
        process.code = 1
        sched.tick()
        self.assertEqual(len(self.launched), 1, "backoff after a crash")
        self.assertEqual(self.store.claim(busy, env["GDBOX_RUNNER_TOKEN"])["id"], task["id"],
                         "the crashed runner's task is resumed")

    def test_a_runner_that_fails_to_start_holds_up_no_other_workstation(self):
        account, _ = self.store.add_account("a")
        broken = self.store.create_workstation(account, "broken")["id"]
        fine = self.store.create_workstation(account, "fine")["id"]
        for ws in (broken, fine):
            self.store.send(account, ws, str(uuid.uuid4()), "go")

        def popen(command, env, stdin):
            if env["GDBOX_WORKSTATION"] == broken:
                raise OSError("no such command")
            return self.popen(command, env, stdin)

        sched = scheduler.Scheduler(self.store, ["runner"], "http://api", "http://proxy", popen=popen)
        with contextlib.redirect_stderr(io.StringIO()) as err:
            sched.tick()
            sched.tick()
        self.assertEqual([env["GDBOX_WORKSTATION"] for env, _ in self.launched], [fine])
        self.assertEqual(sched.failures, {broken: 1}, "backoff after a failed start, as after a crash")
        self.assertIn(broken, err.getvalue())

    def test_a_workstation_deleted_after_it_was_listed_is_skipped(self):
        account, _ = self.store.add_account("a")
        gone = self.store.create_workstation(account, "gone")["id"]
        fine = self.store.create_workstation(account, "fine")["id"]
        self.store.send(account, fine, str(uuid.uuid4()), "go")
        listed = self.store.runnable
        self.store.runnable = lambda: [gone, *listed()]
        self.store.delete_workstation(account, gone)
        sched = scheduler.Scheduler(self.store, ["runner"], "http://api", "http://proxy", popen=self.popen)
        sched.tick()
        self.assertEqual([env["GDBOX_WORKSTATION"] for env, _ in self.launched], [fine])
        self.assertEqual(sched.failures, {})



class Deletion(ServerCase):
    def test_deleting_a_workstation_deletes_its_history(self):
        _, alice = self.user("alice")
        ws = self.workstation(alice)
        keep = self.workstation(alice, "留着的")
        self.message(alice, ws, "我的密码是 hunter2，帮我写进配置")
        self.message(alice, keep, "别动这个")
        self.assertEqual(call(self.base, "DELETE", f"/v1/workstations/{ws}", alice)[0], 204)
        events = call(self.base, "GET", "/v1/events", alice)[1]["events"]
        mine = [e for e in events if e["workstation"] == ws]
        self.assertEqual([e["kind"] for e in mine], ["workstation.deleted"])
        self.assertNotIn("hunter2", json.dumps(events, ensure_ascii=False))
        self.assertTrue(any(e["workstation"] == keep for e in events))

    def test_business_errors_carry_a_stable_code(self):
        _, alice = self.user("alice")
        ws = self.workstation(alice)
        _, sent = self.message(alice, ws, "go")
        self.claim(self.runner(ws))
        status, body = call(self.base, "DELETE", f"/v1/workstations/{ws}", alice)
        self.assertEqual((status, body["code"]), (409, "workstationBusy"))
        status, body = call(self.base, "GET", "/v1/workstations/nope", alice)
        self.assertEqual((status, body["code"]), (404, "workstationGone"))


if __name__ == "__main__":
    unittest.main()
