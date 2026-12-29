import json
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .errors import SidecarError, require


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def loopback_post(url, payload, *, headers=None, timeout=10):
    parsed = urlsplit(url)
    require(parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "::1", "localhost")
            and not parsed.username and not parsed.password, "Expected a loopback HTTP endpoint")
    request = Request(url, data=json.dumps(payload, ensure_ascii=False).encode(),
                      headers={"Content-Type": "application/json", **(headers or {})})
    opener = build_opener(ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=timeout) as response:
        body = response.read(32 * 1024 * 1024 + 1)
        require(len(body) <= 32 * 1024 * 1024, "Local HTTP response limit exceeded")
        return body


class RustCallback:
    def __init__(self, base_url="", token=""):
        self.base_url = base_url.rstrip("/")
        self.headers = {"X-Internal-Token": token}

    def send(self, path, payload):
        if not self.base_url:
            return True
        try:
            loopback_post(f"{self.base_url}/internal/v1/{path}", payload,
                          headers=self.headers, timeout=2)
        except (URLError, TimeoutError, OSError, SidecarError):
            return False
        return True

    def task_event(self, event):
        task = quote(event["taskId"], safe="")
        stage = event["stage"]
        base = f"tasks/{task}"
        payload = {"stage": stage, "message": event["message"], "seq": event["seq"]}
        if event["status"] == "completed":
            return self.send(f"{base}/complete", payload | {"resultPayload": event["result"]})
        if event["status"] == "failed":
            return self.send(f"{base}/fail", payload | {
                "errorCode": event["error"]["code"], "errorMessage": event["error"]["message"],
            })
        if event["status"] == "queued":
            return True
        return self.send(f"{base}/progress", payload | {
            "status": event["status"], "progress": event["progress"], "payload": {"seq": event["seq"]},
        })
