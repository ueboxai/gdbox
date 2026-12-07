"""Access-policy integration against a local Wrangler Worker on port 18739 (see README)."""
from hashlib import sha256
from http.client import HTTPConnection
import json
import secrets
import tempfile
from pathlib import Path
import subprocess
import shutil
import os
import unittest
from urllib.parse import urlencode
import uuid


@unittest.skipUnless(os.environ.get("GDBOX_TEST_WORKER_PORT"), "需要本地 Wrangler/R2 测试实例")
class PlaytestAccess(unittest.TestCase):
    def setUp(self):
        self.bot = str(uuid.uuid4())
        self.game = "play-" + self.bot + ".uebox.ai"
        self.owner = "publish-play.uebox.ai"
        self.version = str(uuid.uuid4())
        self.base = "/v/" + self.version + "/"
        key = "p1_" + secrets.token_hex(32)
        self.auth = {"Authorization":"Bearer "+key}
        # Seed only the local Wrangler/R2 store, never a live account.
        with tempfile.TemporaryDirectory() as tmp:
            record=Path(tmp)/"hash"
            record.write_text(sha256(key.encode()).hexdigest(),encoding="ascii")
            subprocess.run([shutil.which("npx"),"--yes","wrangler@4.171.0","r2","object","put",
                "gdbox-playtests/publishers/"+self.bot,"--local","--persist-to",os.environ["GDBOX_TEST_R2_DIR"],
                "--file",str(record)],check=True,capture_output=True)
        for name in ("index.html", "index.js", "index.wasm", "index.pck"):
            data = name.encode()
            code, _, _ = self.call("PUT", self.owner, "/upload/" + self.bot + self.base + name, data,
                                   self.auth | {"X-Content-SHA256": sha256(data).hexdigest()})
            self.assertEqual(code, 204)
        self.assertEqual(self.call("PUT", self.owner, "/upload/" + self.bot + "/live",
                                   self.version.encode(), self.auth)[0], 204)

    def call(self, method, host, path, data=None, headers=None):
        conn = HTTPConnection("127.0.0.1", int(os.environ["GDBOX_TEST_WORKER_PORT"]), timeout=10)
        try:
            conn.request(method, path, body=data, headers={"Host": host, **(headers or {})})
            r = conn.getresponse()
            return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read()
        finally:
            conn.close()

    def access(self, action=None, revision=None):
        code, _, body = self.call("PUT" if action else "GET", self.owner, "/access/" + self.bot,
                                  action.encode() if action else None,
                                  self.auth | ({"If-Match": revision} if revision else {}))
        return code, json.loads(body)

    def unlock(self, code):
        return self.call("POST", self.game, self.base + "index.html", urlencode({"code": code}),
                         {"Origin": "https://" + self.game, "Content-Type": "application/x-www-form-urlencoded"})

    def test_access_lifecycle(self):
        self.assertEqual(self.call("GET", self.owner, "/access/" + self.bot)[0], 403)
        _, initial = self.access()
        self.assertFalse(initial["locked"])
        wasm = self.base + "index.wasm"
        self.assertEqual(self.call("GET", self.game, wasm)[0], 200)
        code, locked = self.access("generate", initial["revision"])
        self.assertEqual(code, 200)
        self.assertEqual(self.access("public", initial["revision"])[0], 409)
        self.assertNotIn("passcode", self.access()[1])
        for path in ("/", self.base + "index.html", wasm, self.base + "index.pck"):
            for method in ("HEAD", "GET"):
                code, headers, _ = self.call(method, self.game, path)
                self.assertEqual(code, 401, path)
                self.assertIn("no-store", headers["cache-control"])
                if path == "/" or path.endswith(".html"):
                    # Chromium needs a same-origin referrer policy to submit Origin on this form.
                    self.assertEqual(headers["referrer-policy"], "same-origin")
        self.assertEqual(self.unlock("wrong")[0], 401)
        code, headers, _ = self.unlock(locked["passcode"])
        self.assertEqual(code, 303)
        self.assertEqual(headers["location"], self.base + "index.html")
        for attr in ("Secure", "HttpOnly", "SameSite=Lax", "Path=/"):
            self.assertIn(attr, headers["set-cookie"])
        cookie = {"Cookie": headers["set-cookie"].split(";")[0]}
        self.assertEqual(self.call("GET", self.game, wasm, headers=cookie)[2], b"index.wasm")
        code, _, payload = self.call("GET", self.owner, "/access/" + self.bot + "/preview", headers=self.auth)
        self.assertEqual(code, 200)
        preview = {"Cookie": "__Host-gdbox_play=" + json.loads(payload)["ticket"]}
        self.assertEqual(self.call("GET", self.game, wasm, headers=preview)[0], 200)
        _, rotated = self.access("generate", locked["revision"])
        self.assertEqual(self.call("GET", self.game, wasm, headers=preview)[0], 401)
        self.assertEqual(self.call("GET", self.game, wasm, headers=cookie)[0], 401)
        self.assertEqual(self.unlock(locked["passcode"])[0], 401)
        self.assertEqual(self.unlock(rotated["passcode"])[0], 303)
        self.assertEqual(self.access("public", rotated["revision"])[0], 200)
        self.assertEqual(self.call("GET", self.game, wasm)[0], 200)


if __name__ == "__main__":
    unittest.main()
