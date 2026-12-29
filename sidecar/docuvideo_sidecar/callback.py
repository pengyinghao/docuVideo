import json
import logging
from collections import deque
from concurrent.futures import Future
from queue import Empty, Full, Queue
from threading import Lock, Thread
from time import sleep
from urllib.error import URLError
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


LOG = logging.getLogger(__name__)


class RustCallback:
    def __init__(self, base_url="", token=""):
        self.base_url = base_url.rstrip("/")
        self.headers = {"X-Internal-Token": token}
        self.queue = Queue(maxsize=128)
        self.pending = deque(maxlen=128)
        self.worker = None
        self.progress_lock = Lock()
        self.active_progress = set()
        if self.base_url:
            self.worker = Thread(target=self._deliver, name="callback", daemon=True)
            self.worker.start()

    def send(self, path, body, task_id, seq, *, required=False, progress=False):
        if not self.worker:
            return True
        response = Future() if required else None
        message = (path, body | {"taskId": task_id, "seq": seq, "payload": {"seq": seq}})
        if progress:
            with self.progress_lock:
                if task_id in self.active_progress:
                    return False
                try:
                    self.queue.put_nowait((message, response, progress))
                except Full:
                    return False
                self.active_progress.add(task_id)
        else:
            self.queue.put((message, response, progress))
        return response.result() if response else True

    def _post(self, message, *, retry=True):
        path, body = message
        for delay in ((0, 0.05, 0.15) if retry else (0,)):
            if delay:
                sleep(delay)
            try:
                loopback_post(f"{self.base_url}/internal/v1/{path}", body,
                              headers=self.headers, timeout=0.75)
            except (URLError, TimeoutError, OSError, SidecarError, ValueError):
                continue
            return True
        return False

    def _deliver(self):
        while True:
            try:
                item = self.queue.get(timeout=0.5)
            except Empty:
                for _ in range(len(self.pending)):
                    message = self.pending.popleft()
                    if not self._post(message, retry=False):
                        self.pending.append(message)
                        break
                    if not self.queue.empty():
                        break
                continue
            if item is None:
                return
            message, response, progress = item
            task_id = message[1]["taskId"]
            # A newer update supersedes undelivered updates for the same task.
            self.pending = deque((entry for entry in self.pending if entry[1]["taskId"] != task_id),
                                 maxlen=self.pending.maxlen)
            ok = self._post(message)
            if progress:
                with self.progress_lock:
                    self.active_progress.discard(task_id)
            if response is not None:
                response.set_result(ok)
            elif not ok:
                self.pending.append(message)
                LOG.warning("Callback pending for task %s seq %s", task_id, message[1]["seq"])

    def close(self):
        if self.worker:
            self.queue.put(None)
            self.worker.join()
            self.worker = None

    def task_event(self, event):
        status = event["status"]
        if status == "queued":
            return
        base = f"tasks/{quote(event['taskId'], safe='')}"
        body = {"stage": event["stage"], "message": event["message"]}
        if status == "completed":
            path = f"{base}/complete"
            body["resultPayload"] = event["result"]
        elif status == "failed":
            path = f"{base}/fail"
            body.update(errorCode=event["error"]["code"], errorMessage=event["error"]["message"])
        else:
            path = f"{base}/progress"
            body.update(status=status, progress=event["progress"])
            if status == "cancelled":
                body.update(errorCode=event["error"]["code"], errorMessage=event["error"]["message"])
        self.send(path, body, event["taskId"], event["seq"], progress=status == "running")
