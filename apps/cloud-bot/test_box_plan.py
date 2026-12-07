"""A stale bridge must never receive project source; custom providers stay opt-in."""
import hmac
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

import box_plan
import host
import playtests
import urllib.request


class BridgeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.secret = "a" * 64
        self.valid = True
        self.requests = []
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def serve(self):
                nonce = self.headers["X-GDBox-Challenge"]
                def mac(purpose):
                    return hmac.digest(fixture.secret.encode(), (purpose + ":" + nonce).encode(), "sha256").hex()
                expected = mac(self.command + self.path)
                if self.headers["Authorization"] != "Bearer " + expected:
                    return self.send_error(403)
                size = int(self.headers.get("Content-Length", "0"))
                fixture.requests.append((self.path, self.rfile.read(size)))
                data = {"ready": True, "model": "test", "proof": mac("server") if fixture.valid else ""}
                if self.path == "/complete":
                    data = {"text": "done"}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            do_GET = do_POST = serve

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        record = Path(temp.name) / "cloud-bot/model-bridge.json"
        record.parent.mkdir()
        record.write_text(json.dumps({"port": server.server_port, "token": self.secret}))
        self.enterContext(patch.dict(os.environ, {"GDBOX_DESKTOP_PROFILE": temp.name, "GDBOX_MODEL": "", "GDBOX_MODEL_BASE_URL": ""}))

    def test_only_authenticated_desktop_receives_source(self):
        self.valid = False
        with self.assertRaises(ValueError):
            box_plan.call("complete", {"messages": ["private project"]})
        self.assertEqual(self.requests, [("/status", b"")])
        self.valid = True
        self.assertEqual(box_plan.call("complete", {"messages": ["source"]}), {"text": "done"})
        self.assertEqual(json.loads(self.requests[-1][1]), {"messages": ["source"]})
        self.assertEqual(box_plan.status()["modelHint"], "Box Plan · test")

    def test_explicit_custom_configuration_does_not_use_plan(self):
        with patch.dict(os.environ, {"GDBOX_MODEL": "custom"}):
            self.assertFalse(box_plan.status()["modelReady"])
            with patch.dict(os.environ, {"GDBOX_MODEL_BASE_URL": "http://localhost"}):
                self.assertEqual(box_plan.status()["modelSource"], "custom")
        self.assertEqual(self.requests, [])

    def test_invalid_plan_retries_before_applying_changes(self):
        valid = json.dumps({"files": {"main.gd": "extends Node"}, "reply":"updated"})
        with patch.object(box_plan, "call", side_effect=[{"text":"invalid"}, {"text":valid}]) as model:
            result = host.ask_model("edit", {}, [])
        self.assertEqual(result["action"], "edit")
        self.assertEqual(model.call_count, 2)
        with patch.object(box_plan, "call", return_value={"text":"invalid"}):
            with self.assertRaisesRegex(ValueError, "工程已保留"):
                host.ask_model("edit", {}, [])

    def test_retry_does_not_repeat_a_password_change(self):
        for path, retries in [("upload/bot/live", 1), ("access/bot", 0)]:
            request = urllib.request.Request("https://test.invalid/" + path, data=b"x", method="PUT")
            with patch("urllib.request.build_opener") as opener, patch.object(playtests.time, "sleep"):
                send = opener.return_value.open
                send.side_effect = [ConnectionResetError(), "accepted"]
                if retries:
                    self.assertEqual(playtests.cloud_open(request, 10), "accepted")
                else:
                    with self.assertRaises(ConnectionResetError):
                        playtests.cloud_open(request, 10)
                self.assertEqual(send.call_count, retries + 1)
