"""Call the paired desktop's loopback model service. Plan credentials stay in GDBox."""
import json
import hmac
import os
import secrets
from pathlib import Path
import urllib.error
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def call(path, payload=None):
    profile = os.environ.get("GDBOX_DESKTOP_PROFILE")
    offline = "请打开已配套升级的电脑 GDBox，再使用工作台的 Box Plan。"
    if not profile:
        raise ValueError(offline)
    try:
        record = json.loads((Path(profile)/"cloud-bot"/"model-bridge.json").read_bytes())
        port, token = record["port"], record["token"]
        if type(port) is not int or not 0 < port < 65536 or not isinstance(token, str) or len(token) != 64:
            raise ValueError("invalid registration")
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        nonce = secrets.token_hex(16)
        def mac(purpose):
            return hmac.digest(token.encode(), (purpose + ":" + nonce).encode(), "sha256").hex()
        def exchange(route, data=None):
            method = "POST" if data is not None else "GET"
            request = urllib.request.Request(f"http://127.0.0.1:{port}/{route}", data=data,
                headers={"Authorization": "Bearer " + mac(method + "/" + route),
                         "X-GDBox-Challenge": nonce, "Content-Type": "application/json"})
            with opener.open(request, timeout=300 if data is not None else 2) as response:
                return json.loads(response.read(2_000_000))
        info = exchange("status")
        if not hmac.compare_digest(info.get("proof", ""), mac("server")):
            raise ValueError("invalid desktop response")
        if payload is None:
            return info
        return exchange(path, json.dumps(payload, ensure_ascii=False).encode())
    except urllib.error.HTTPError as err:
        if err.code in (409, 502):
            try:
                hint = json.loads(err.read(2048)).get("error")
            except (ValueError, AttributeError):
                hint = None
            raise ValueError(hint if isinstance(hint, str) else "Box Plan 请求失败，请检查套餐状态。") from None
        raise ValueError(offline) from None
    except (OSError, ValueError, KeyError, TypeError):
        raise ValueError(offline) from None


def status():
    if os.environ.get("GDBOX_MODEL") or os.environ.get("GDBOX_MODEL_BASE_URL"):
        ready = bool(os.environ.get("GDBOX_MODEL") and os.environ.get("GDBOX_MODEL_BASE_URL"))
        return {"modelReady": ready, "modelSource": "custom", "modelHint":
            "已使用自定义模型" if ready else "自定义模型配置不完整，请检查模型名和服务地址。"}
    try:
        info = call("status")
        ready = info.get("ready") is True
        return {"modelReady": ready, "modelSource": "boxPlan", "modelHint":
            "Box Plan · " + str(info.get("model", "")) if ready else info.get("hint")}
    except ValueError as error:
        return {"modelReady": False, "modelSource": "boxPlan", "modelHint": str(error)}
