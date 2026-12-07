"""Exercise the owner directory, legacy projection and queue races through the real HTTP handler."""
import concurrent.futures
import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import uuid
from http.server import ThreadingHTTPServer
import host
import library


class DirectoryTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        original = host.STATE
        self.addCleanup(setattr,host,"STATE",original)
        host.STATE = Path(temp.name)
        host.setup()
        self.bot,self.token = host.new_bot("保留的项目")
        path = host.STATE/"local-bots.json"
        path.write_text(json.dumps([{"id":self.bot,"name":"保留的项目","token":self.token}]),encoding="utf8")
        self.owner = library.bootstrap(host.database,host.STATE)
        self.server = ThreadingHTTPServer(("127.0.0.1",0),host.Handler)
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def api(self, token, path, data=None):
        req = urllib.request.Request(f"http://127.0.0.1:{self.server.server_port}"+path,
            headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"},
            data=json.dumps(data).encode() if data is not None else None)
        try:
            with urllib.request.urlopen(req,timeout=10) as resp:
                return resp.status,json.load(resp)
        except urllib.error.HTTPError as err:
            return err.code,json.load(err)

    def test_migration_concurrency_repair_and_access(self):
        path = "/api/workspaces"
        self.assertEqual(library.bootstrap(host.database,host.STATE),self.owner)
        self.assertEqual(self.api(self.token,path)[0],401)
        self.assertEqual(self.api(self.owner,"/jobs")[0],401)
        self.assertEqual(self.api(self.owner,path,{"action":"open","id":self.bot})[1]["token"],self.token)
        data = {"action":"create","id":str(uuid.uuid4()),"name":"多人同时创建"}
        with concurrent.futures.ThreadPoolExecutor(6) as pool:
            replies = list(pool.map(lambda _: self.api(self.owner,path,data),range(6)))
        self.assertTrue(all(code == 200 and len(body["workspaces"]) == 2 for code,body in replies))
        self.assertTrue(all("token" not in r for r in replies[0][1]["workspaces"]))
        self.assertEqual(self.api(self.owner,path,{**data,"id":str(uuid.uuid4())})[0],400)
        self.assertEqual(self.api(self.owner,path,{**data,"action":"rename","name":"新名称"})[0],200)
        projection = host.STATE/"local-bots.json"
        projection.unlink()
        self.assertEqual(library.bootstrap(host.database,host.STATE),self.owner)
        self.assertTrue(projection.read_bytes().isascii())
        saved = json.loads(projection.read_text(encoding="utf8"))
        self.assertEqual([b["name"] for b in saved],["保留的项目","新名称"])
        self.assertEqual(self.api(saved[1]["token"],"/jobs")[1]["name"],"新名称")

    def test_cancel_is_scoped_idempotent_and_never_replays(self):
        job = self.api(self.token,"/jobs",{"request":str(uuid.uuid4()),"message":"/检查"})[1]["id"]
        url = "/jobs/"+job+"/cancel"
        other,other_key = host.new_bot("独立")
        self.assertEqual(self.api(other_key,url,{})[0],404)
        self.assertEqual(self.api(self.token,url,{})[0],200)
        self.assertEqual(self.api(self.token,url,{})[0],200)
        self.assertIsNone(host.claim())
        row = self.api(self.token,"/jobs")[1]["jobs"][0]
        self.assertEqual((row["status"],row["cancelled"],row["can_cancel"]),("failed",1,0))
        job2 = self.api(self.token,"/jobs",{"request":str(uuid.uuid4()),"message":"/检查"})[1]["id"]
        self.assertEqual(host.claim()["id"],job2)
        self.assertEqual(self.api(self.token,"/jobs/"+job2+"/cancel",{})[0],409)
        with host.database() as db:
            db.execute("UPDATE jobs SET status='queued' WHERE id=?",(job2,))
        self.assertEqual(self.api(self.token,"/jobs/"+job2+"/cancel",{})[0],409)
