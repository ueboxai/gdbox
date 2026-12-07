"""Run against the real Docker image; temp database, test-only volumes."""
import json
import io
import http.client
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import urllib.error
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import host


class ModelFixture(BaseHTTPRequestHandler):
    calls = []
    def do_POST(self):
        doc = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        ModelFixture.calls.append(doc)
        req = json.loads(doc["messages"][-1]["content"])
        scene = req["project"]["main.tscn"]
        files = {"broken.gd": "extends ???"} if req["request"] == "invalid" else {"main.tscn": scene.replace('text = "Beta"', 'text = "Model result"')}
        result = {"reply": "fixture reply", "files": files, "screenshot": True}
        data = json.dumps({"choices": [{"message": {"content": json.dumps(result)}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def log_message(self, *args):
        pass


class Integration(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        host.STATE = Path(self.temp.name)
        host.setup()
        self.a, self.ta = host.new_bot("A")
        self.b, self.tb = host.new_bot("B")
        for bot in (self.a, self.b):
            self.addCleanup(subprocess.run, ["docker", "volume", "rm", "gdbox-project-" + bot,"gdbox-desktop-"+bot+"-home"], capture_output=True)
        self.model = ThreadingHTTPServer(("127.0.0.1", 0), ModelFixture)
        threading.Thread(target=self.model.serve_forever, daemon=True).start()
        self.addCleanup(self.model.server_close)
        self.addCleanup(self.model.shutdown)
        self.port = ThreadingHTTPServer(("127.0.0.1", 0), host.Handler)
        self.url = "http://127.0.0.1:" + str(self.port.server_port)
        self.port.server_close()
        self.start()
        self.addCleanup(self.stop)

    def start(self):
        env = dict(os.environ, GDBOX_MODEL_BASE_URL="http://127.0.0.1:%s/v1" % self.model.server_port, GDBOX_MODEL="fixture")
        env.pop("GDBOX_PLAY_PUBLISH_KEY", None)
        self.proc = subprocess.Popen([sys.executable, "-B", str(host.ROOT/"host.py"), "--state", self.temp.name,
                                     "serve", "--port", self.url.split(":")[-1]], env=env)
        for _ in range(100):
            try:
                urllib.request.urlopen(self.url, timeout=1).close()
                return
            except OSError:
                if self.proc.poll() is not None:
                    self.fail("服务未启动")
                time.sleep(.1)
        self.fail("服务未就绪")

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait(10)

    def http(self, token, path, data=None):
        req = urllib.request.Request(self.url + path, headers={"Authorization": "Bearer " + token},
                                     data=None if data is None else json.dumps(data).encode())
        with urllib.request.urlopen(req, timeout=20) as res:
            return res.read() if path.startswith("/image/") else json.load(res)

    def submit(self, token, message, key=None):
        return self.http(token, "/jobs", {"request": key or str(uuid.uuid4()), "message": message})["id"]

    def finish(self, token, job):
        for _ in range(210):
            row = next(r for r in self.http(token, "/jobs")["jobs"] if r["id"] == job)
            if row["status"] in {"done", "failed"}:
                return row
            time.sleep(.5)
        self.fail("任务超时")

    def test_web_publish_update_and_rollback(self):
        def done(token, message):
            job = self.submit(token, message)
            result = self.finish(token, job)
            self.assertEqual(result["status"], "done", result["reply"])
            return job

        done(self.ta, "/标题 First build")
        first = done(self.ta, "/发布试玩")
        done(self.ta, "/标题 Second build")
        second = done(self.ta, "/发布试玩")
        versions = self.http(self.ta, "/jobs")["releases"]
        self.assertEqual([r["id"] for r in versions], [second, first])
        self.assertTrue(versions[0]["active"])
        self.assertFalse(versions[1]["active"])
        self.assertEqual(self.http(self.tb, "/jobs")["releases"], [])
        bad = self.finish(self.tb, self.submit(self.tb, "/回滚 " + first))
        self.assertEqual(bad["status"], "failed")
        root = host.STATE / "playtests" / self.a
        self.assertNotEqual((root / first / "index.pck").read_bytes(), (root / second / "index.pck").read_bytes())
        subprocess.run(["docker", "run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL",
                        "--mount", host.prepare_home(self.a),
                        "--entrypoint", "touch", host.IMAGE, "/home/bot/.gdbox-work/project/unsupported.cs"], check=True)
        failed = self.finish(self.ta, self.submit(self.ta, "/发布试玩"))
        self.assertEqual(failed["status"], "failed")
        self.assertIn("unsupported.cs", failed["reply"])
        self.assertEqual(self.http(self.ta, "/jobs")["releases"], versions)
        expected = versions[0]["stable"]
        done(self.ta, "/回滚 " + first)
        self.stop()
        self.start()
        restored = self.http(self.ta, "/jobs")["releases"]
        self.assertEqual(next(x["id"] for x in restored if x["active"]), first)
        self.assertEqual(restored[0]["stable"], expected)
        endpoint = urllib.parse.urlsplit(expected)
        conn = http.client.HTTPConnection("127.0.0.1", endpoint.port, timeout=5)
        try:
            conn.request("GET", "/", headers={"Host": endpoint.netloc})
            self.assertEqual(conn.getresponse().getheader("Location"), "/v/" + first + "/index.html")
        finally:
            conn.close()

    def test_real_projects(self):
        key = str(uuid.uuid4())
        job_a = self.submit(self.ta, "/标题 Alpha", key)
        job_b = self.submit(self.tb, "/标题 Beta")
        self.assertEqual(self.submit(self.ta, "/标题 Alpha", key), job_a)
        with self.assertRaises(urllib.error.HTTPError) as reused:
            self.submit(self.ta, "/检查", key)
        self.assertEqual(reused.exception.code, 409)
        for token, job in [(self.ta, job_a), (self.tb, job_b)]:
            row = self.finish(token, job)
            self.assertEqual(row["status"], "done", row["reply"])
        a = self.http(self.ta, "/image/" + job_a)
        b = self.http(self.tb, "/image/" + job_b)
        self.assertTrue(a.startswith(b"\x89PNG") and b.startswith(b"\x89PNG"))
        self.assertNotEqual(a, b)
        with self.assertRaises(urllib.error.HTTPError) as wrong_bot:
            self.http(self.tb, "/image/" + job_a)
        self.assertEqual(wrong_bot.exception.code, 404)
        with self.assertRaises(urllib.error.HTTPError) as unauthorized:
            self.http("bad", "/jobs")
        self.assertEqual(unauthorized.exception.code, 401)
        self.assertEqual([r["id"] for r in self.http(self.tb, "/jobs")["jobs"]], [job_b])
        saved = host.container(self.a, {"action": "context"}, str(uuid.uuid4()))["files"]
        self.assertIn('text = "Alpha"', saved["main.tscn"])
        broken = self.finish(self.ta, self.submit(self.ta, "invalid"))
        self.assertEqual(broken["status"], "failed", broken["reply"])
        self.assertEqual(saved, host.container(self.a, {"action": "context"}, str(uuid.uuid4()))["files"])
        natural = self.finish(self.tb, self.submit(self.tb, "change scene"))
        self.assertEqual(natural["status"], "done", natural["reply"])
        self.assertIn('text = "Model result"', host.container(self.b, {"action": "context"}, str(uuid.uuid4()))["files"]["main.tscn"])
        self.assertNotIn("Alpha", json.dumps(ModelFixture.calls[-1]))
        self.assertIn("Beta", json.dumps(ModelFixture.calls[-1]))
        # Simulate losing the host after a published edit but before storing its reply.
        self.stop()
        with host.database() as db:
            db.execute("UPDATE jobs SET status='running',image=NULL,reply=NULL WHERE id=?", (job_a,))
        self.start()
        self.assertEqual(self.finish(self.ta, job_a)["status"], "done")
        self.assertEqual(a, self.http(self.ta, "/image/" + job_a))
        check = self.finish(self.ta, self.submit(self.ta, "/检查"))
        self.assertEqual(check["status"], "done", check["reply"])
        self.assertEqual(saved, host.container(self.a, {"action": "context"}, str(uuid.uuid4()))["files"])
        export = self.submit(self.ta, "/导出")
        self.assertEqual(self.finish(self.ta, export)["status"], "done")
        req = urllib.request.Request(self.url + "/project/" + export, headers={"Authorization":"Bearer " + self.ta})
        with urllib.request.urlopen(req) as response:
            archive = response.read()
        with zipfile.ZipFile(io.BytesIO(archive)) as content:
            self.assertIn(b'Alpha', content.read("main.tscn"))
        req = urllib.request.Request(self.url + "/import", data=archive,
                                    headers={"Authorization":"Bearer " + self.tb, "X-Request-ID":str(uuid.uuid4())})
        with urllib.request.urlopen(req) as response:
            imported = json.load(response)["id"]
        self.assertEqual(self.finish(self.tb, imported)["status"], "done")
        self.assertEqual(saved, host.container(self.b, {"action":"context"}, str(uuid.uuid4()))["files"])


if __name__ == "__main__":
    unittest.main()
