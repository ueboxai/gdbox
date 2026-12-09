"""Model proxy: the only process on the server that holds model credentials.

Runners call it with their runner token, exactly like an OpenAI-compatible endpoint. The proxy
checks which workstation and account the token belongs to, applies that account's daily budget,
swaps in the upstream key and records usage. Runners never see a key.

Configuration is `models.json` in the state directory, written by the server's administrator:

    {"upstreams": [{"baseUrl": "https://example.com/v1", "apiKey": "...", "models": ["model-a"]}],
     "dailyTokenBudget": 2000000}

Request and response bodies are passed through and never logged.
"""
import json
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

MAX_REQUEST = 32 * 1024 * 1024
LOCAL = {"127.0.0.1", "::1", "localhost"}


class ConfigError(Exception):
    pass


def load_config(path):
    path = Path(path)
    if not path.is_file():
        raise ConfigError("服务器还没有配置模型：请管理员在 " + str(path) + " 填写模型服务")
    config = json.loads(path.read_text(encoding="utf-8"))
    upstreams = config.get("upstreams")
    if not isinstance(upstreams, list) or not upstreams:
        raise ConfigError("models.json 里没有可用的模型服务")
    routes = {}
    for upstream in upstreams:
        base = str(upstream.get("baseUrl", "")).rstrip("/")
        parts = urlsplit(base)
        if parts.scheme != "https" and not (parts.scheme == "http" and parts.hostname in LOCAL):
            raise ConfigError("远程模型地址需要 HTTPS：" + base)
        for name in upstream.get("models", []):
            routes[str(name)] = {"base": base, "key": str(upstream.get("apiKey", ""))}
    budget = config.get("dailyTokenBudget")
    return {"routes": routes, "budget": int(budget) if budget else None}


class Handler(BaseHTTPRequestHandler):
    server_version = "gdbox-model-proxy"
    sys_version = ""

    def log_message(self, *args):
        pass

    def fail(self, status, message):
        body = json.dumps({"error": {"message": message}}, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def caller(self):
        header = self.headers.get("Authorization", "")
        return self.server.store.runner(header[7:]) if header.startswith("Bearer ") else None

    def config(self):
        return load_config(self.server.config_path)

    def do_GET(self):
        if self.path.rstrip("/") != "/v1/models":
            return self.fail(404, "未找到")
        if not self.caller():
            return self.fail(401, "无效的工作台凭据")
        try:
            routes = self.config()["routes"]
        except (ConfigError, ValueError) as err:
            return self.fail(503, str(err))
        body = json.dumps({"object": "list", "data": [{"id": m, "object": "model"} for m in routes]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path.rstrip("/") != "/v1/chat/completions":
            return self.fail(404, "未找到")
        who = self.caller()
        if not who:
            return self.fail(401, "无效的工作台凭据")
        try:
            config = self.config()
        except (ConfigError, ValueError) as err:
            return self.fail(503, str(err))
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_REQUEST:
                raise ValueError
            request = json.loads(self.rfile.read(length))
            name = request["model"]
        except (ValueError, KeyError, TypeError):
            return self.fail(400, "请求无效")
        route = config["routes"].get(name)
        if not route:
            return self.fail(400, "这台服务器没有配置模型 " + str(name))
        store = self.server.store
        if config["budget"] is not None:
            used = store.used_today(who["account"])
            if used >= config["budget"]:
                return self.fail(429, f"今天的模型用量已达上限（{used} / {config['budget']} tokens），明天再继续")
        streaming = request.get("stream") is True
        if streaming:
            request["stream_options"] = {**(request.get("stream_options") or {}), "include_usage": True}
        headers = {"Content-Type": "application/json"}
        if route["key"]:
            headers["Authorization"] = "Bearer " + route["key"]
        upstream = urllib.request.Request(route["base"] + "/chat/completions",
                                          data=json.dumps(request).encode(), headers=headers)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler(
            {} if urlsplit(route["base"]).hostname in LOCAL else None))
        try:
            response = opener.open(upstream, timeout=600)
        except urllib.error.HTTPError as err:
            body = err.read(200_000)
            self.send_response(err.code)
            self.send_header("Content-Type", err.headers.get("Content-Type", "application/json"))
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            return self.fail(502, "模型服务连不上：" + str(getattr(err, "reason", err))[:200])
        usage = None
        alive = True

        def forward(write):
            nonlocal alive
            if not alive:
                return
            try:
                write()
            except OSError:
                # The runner hung up. The upstream tokens are spent either way: stop writing, but
                # keep reading so the usage at the end of the stream is still billed.
                alive = False
                self.close_connection = True

        def head(length=None):
            self.send_response(response.status)
            self.send_header("Content-Type", response.headers.get("Content-Type", "application/json"))
            if length is None:
                self.send_header("Cache-Control", "no-cache")
            else:
                self.send_header("Content-Length", str(length))
            self.end_headers()

        try:
            with response:
                if streaming:
                    forward(head)
                    for line in iter(response.readline, b""):
                        forward(lambda: (self.wfile.write(line), self.wfile.flush()))
                        if line.startswith(b"data: {"):
                            try:
                                usage = json.loads(line[6:]).get("usage") or usage
                            except ValueError:
                                pass
                else:
                    body = response.read()
                    try:
                        usage = json.loads(body).get("usage")
                    except ValueError:
                        usage = None
                    forward(lambda: (head(len(body)), self.wfile.write(body)))
        finally:
            if isinstance(usage, dict):
                store.record_usage(who["account"], name, usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0))


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, store, config_path):
        self.store = store
        self.config_path = Path(config_path)
        super().__init__(address, Handler)


def serve(store, host, port, config_path):
    Server((host, port), store, config_path).serve_forever()


if __name__ == "__main__":
    raise SystemExit("用 server.py proxy 启动")
