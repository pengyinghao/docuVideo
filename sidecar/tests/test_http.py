import json
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.runner import check_cancel
from docuvideo_sidecar.server import SidecarServer


@contextmanager
def serving(server):
    thread = Thread(target=server.serve_forever)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def request(base, path, body=None, token="test-token"):
    return urlopen(Request(
        base + path, data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "X-Internal-Token": token},
    ), timeout=5)


def get_json(base, path, body=None, **kwargs):
    with request(base, path, body, **kwargs) as response:
        return json.load(response)


def test_health_task_events_replay_and_rust_callback(source):
    received = []
    completed = Event()

    class RustStub(BaseHTTPRequestHandler):
        def do_POST(self):
            received.append((self.path, self.headers["X-Internal-Token"],
                             json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(200)
            self.end_headers()
            if self.path.endswith("/complete"):
                completed.set()

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), RustStub)) as callback_url:
        with serving(SidecarServer(Config(port=0, token="test-token", callback_url=callback_url,
                                          callback_token="rust-token"))) as base:
            health = get_json(base, "/health", token="")
            assert health["ffmpegOk"] and not health["modelsReady"]["whisperFilesPresent"]
            with pytest.raises(HTTPError) as unauthorized:
                get_json(base, "/voices", token="incorrect")
            assert unauthorized.value.code == 401
            task = get_json(base, "/tasks", {
                "taskId": "rust-task", "kind": "media.probe", "payload": {"path": str(source)},
            })
            assert task["taskId"] == "rust-task"
            with request(base, "/tasks/rust-task/events") as response:
                assert response.headers.get_content_type() == "application/x-ndjson"
                events = [json.loads(line) for line in response]
            assert [event["seq"] for event in events] == [1, 2, 3]
            assert all({"taskId", "stage", "progress", "message"} <= event.keys() for event in events)
            assert events[-1]["status"] == "completed" and events[-1]["result"]["hasAudio"]
            with request(base, "/tasks/rust-task/events?afterSeq=2") as response:
                assert [json.loads(line) for line in response] == events[-1:]
            assert get_json(base, "/tasks/rust-task")["progress"] == 100
            assert completed.wait(3)
    assert [item[0] for item in received] == [
        "/internal/v1/tasks/rust-task/progress", "/internal/v1/tasks/rust-task/complete",
    ]
    assert all(item[1] == "rust-token" for item in received)
    assert received[-1][2]["resultPayload"]["duration"] == 4


def test_http_errors_and_cancel():
    started = Event()

    def polling(_payload, _progress, cancel):
        started.set()
        cancel.wait(3)
        check_cancel(cancel)

    server = SidecarServer(Config(port=0, token="test-token"))
    server.tasks.operations["test.poll"] = polling
    with serving(server) as base:
        for url, body, code in [
            ("/tasks/missing", None, "NOT_FOUND"),
            ("/tasks", {"kind": "unknown"}, "NOT_IMPLEMENTED"),
            ("/tasks", {}, "BAD_REQUEST"),
        ]:
            with pytest.raises(HTTPError) as err:
                get_json(base, url, body)
            with err.value as response:
                assert json.load(response)["code"] == code

        running = get_json(base, "/tasks", {"kind": "test.poll"})["taskId"]
        assert started.wait(2)
        queued = get_json(base, "/tasks", {"kind": "test.poll"})["taskId"]
        for identifier in (queued, running):
            assert get_json(base, f"/tasks/{identifier}/cancel", {})["cancelRequested"]
            with request(base, f"/tasks/{identifier}/events") as response:
                terminal = [json.loads(line) for line in response][-1]
            assert terminal["status"] == "cancelled"
            assert terminal["error"]["code"] == "CANCELLED"
        with pytest.raises(HTTPError) as err:
            get_json(base, f"/tasks/{running}/cancel", {})
        with err.value as response:
            assert json.load(response)["code"] == "INVALID_TRANSITION"
