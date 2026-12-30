import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.pipeline.providers import CloudProvider, LocalHTTPProvider, RoutedProvider
from docuvideo_sidecar.server import operations


SECRET = "fixture-cloud-secret"
SCRIPT = {"segment": {"id": "clip", "srcIn": 0, "srcOut": 5, "status": "keep"},
          "planConfirmed": True, "allowFallback": False}


@pytest.fixture
def endpoint():
    class Stub(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            self.server.calls.append((self.path, self.headers["Authorization"], request))
            self.server.received.set()
            if self.server.block:
                self.server.release.wait(3)
            response = {"choices": [{"message": {"content": self.server.content}}]}
            if self.server.usage is not None:
                response["usage"] = self.server.usage
            body = json.dumps(response).encode()
            statuses = self.server.statuses
            self.send_response(statuses.pop(0) if statuses else self.server.status)
            if self.server.retry_after is not None:
                self.send_header("Retry-After", self.server.retry_after)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Stub) as server:
        server.calls, server.status = [], 200
        server.content = '{"candidates":["清晨列车到站。"]}'
        server.received, server.release = Event(), Event()
        server.block = False
        server.usage, server.statuses, server.retry_after = None, [], None
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server, f"http://127.0.0.1:{server.server_port}/v1"
        finally:
            server.release.set()
            server.shutdown()
            thread.join()


def configure(base):
    return Config(cloud_enabled="true", cloud_base_url=base, cloud_model="test-model", cloud_api_key=SECRET)


def test_cloud_env_gate_and_script_routing(endpoint, media, monkeypatch):
    server, base = endpoint
    for name, value in {"ENABLED": "false", "BASE_URL": base, "MODEL": "test-model",
                        "API_KEY": SECRET}.items():
        monkeypatch.setenv("DOCUVIDEO_CLOUD_" + name, value)
    disabled = Config.from_env()
    assert CloudProvider(disabled).health() == {"enabled": False, "configured": True, "available": False}
    with pytest.raises(SidecarError, match="not configured"):
        operations(media, CloudProvider(disabled))["pipeline.script"](SCRIPT | {"useCloud": True}, None, None)
    assert server.calls == []

    monkeypatch.setenv("DOCUVIDEO_CLOUD_ENABLED", "true")
    cloud = CloudProvider(Config.from_env())
    run = operations(media, cloud)["pipeline.script"]
    assert run(SCRIPT | {"allowCloudFallback": False}, None, None)["stub"]
    assert run(SCRIPT | {"useModel": False, "useCloud": True}, None, None)["stub"]
    assert server.calls == []
    result = run(SCRIPT, None, None)
    assert result["inferenceSource"] == "cloud" and not result["stub"]
    assert result["candidates"][0]["text"] == "清晨列车到站。"
    path, auth, request = server.calls[0]
    assert (path, auth, request["model"]) == ("/v1/chat/completions", "Bearer " + SECRET, "test-model")
    assert "budgetChars" in request["messages"][1]["content"]
    assert SECRET not in repr(disabled) + str(result) + str(cloud.health())


@pytest.mark.parametrize(("status", "content", "code"), [
    (401, SECRET, "INFERENCE_UNAVAILABLE"),
    (429, SECRET, "CLOUD_RATE_LIMITED"),
    (404, SECRET, "MODEL_MISSING"),
    (507, SECRET, "MEMORY_INSUFFICIENT"),
    (500, "out of memory " + SECRET, "MEMORY_INSUFFICIENT"),
    (200, "invalid " + SECRET, "INFERENCE_UNAVAILABLE"),
    (200, '{"candidates":[7]}', "INFERENCE_UNAVAILABLE"),
    (200, json.dumps({"candidates": [SECRET]}), "INFERENCE_UNAVAILABLE"),
])
def test_cloud_error_mapping(endpoint, status, content, code, caplog):
    server, base = endpoint
    server.status, server.content = status, content
    cloud = CloudProvider(configure(base))
    with pytest.raises(SidecarError) as error:
        cloud.infer("script", {})
    assert error.value.code == code
    assert not cloud.health()["available"]
    assert SECRET not in str(error.value.as_dict()) + caplog.text


@pytest.mark.parametrize("cancel", [False, True])
def test_cloud_timeout_and_cancellation(endpoint, cancel):
    server, base = endpoint
    server.block = True
    event = Event()

    def cancel_on_request():
        if server.received.wait(2):
            event.set()

    if cancel:
        Thread(target=cancel_on_request, daemon=True).start()
    cloud = CloudProvider(configure(base), timeout=2 if cancel else .15)
    with pytest.raises(SidecarError) as error:
        cloud.infer("script", {}, cancel_event=event)
    assert error.value.code == ("CANCELLED" if cancel else "INFERENCE_UNAVAILABLE")


def test_cloud_vision_and_local_priority(endpoint, monkeypatch):
    server, base = endpoint
    cloud = CloudProvider(configure(base))
    local = LocalHTTPProvider("http://127.0.0.1:1/infer", "local")
    local_response = {"candidates": ["本机候选"], "modelVersion": "local"}
    monkeypatch.setattr(local, "infer", lambda *args, **kwargs: local_response)
    local_first = RoutedProvider(local, cloud, cloud_first=False, local_fallback=True)
    assert local_first.infer("script", {}) == local_response
    assert not server.calls
    server.content = '{"reasonType":"keep","reason":"列车到站","sceneSummary":"站台","confidence":0.8}'
    result = cloud.infer("segment", {"frames": [{"time": 0, "jpegBase64": "/9j/2Q=="}]})
    assert result["inferenceSource"] == "cloud"
    assert server.calls[0][2]["messages"][1]["content"][1]["image_url"]["url"].startswith("data:image/jpeg;")
    server.status = 429
    cloud_first = RoutedProvider(local, cloud, cloud_first=True, local_fallback=True)
    fallback = cloud_first.infer("script", {})
    assert fallback["inferenceSource"] == "local"
    assert fallback["fallbackError"]["code"] == "CLOUD_RATE_LIMITED"


def test_cloud_reports_usage_after_retry_and_omits_unsupplied_usage(endpoint, media):
    server, base = endpoint
    server.statuses = [429, 200]
    server.retry_after = "0"
    server.usage = {"prompt_tokens": 32, "completion_tokens": 8, "total_tokens": 40,
                    "provider_detail": "ignored"}
    run = operations(media, CloudProvider(configure(base)))["pipeline.script"]
    result = run(SCRIPT | {"useCloud": True}, None, None)
    assert result["cloudUsage"] == {"prompt_tokens": 32, "completion_tokens": 8, "total_tokens": 40}
    assert len(server.calls) == 2
    server.usage = None
    assert "cloudUsage" not in run(SCRIPT | {"useCloud": True}, None, None)


def test_cloud_retry_after_longer_than_deadline(endpoint):
    server, base = endpoint
    server.status, server.retry_after = 429, "300"
    with pytest.raises(SidecarError) as error:
        CloudProvider(configure(base), timeout=1).infer("script", {})
    assert error.value.code == "CLOUD_RATE_LIMITED"
    assert len(server.calls) == 1


def test_cloud_segment_task_sums_only_reported_totals(endpoint, media, source):
    from docuvideo_sidecar.pipeline.segment import segment_video

    server, base = endpoint
    server.content = '{"reasonType":"keep","reason":"样片","sceneSummary":"测试画面","confidence":0.8}'
    server.usage = {"prompt_tokens": 100, "completion_tokens": 9, "total_tokens": 109}
    cloud = CloudProvider(configure(base))
    result = segment_video(media, source, cloud, max_model_segments=0, allow_fallback=False)
    assert result["cloudUsage"] == {key: value * len(server.calls) for key, value in server.usage.items()}
    assert all(segment["cloudUsage"] == server.usage for segment in result["segments"])
