import json
import socket
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.runner import CommandFailed, check_cancel
from docuvideo_sidecar.server import SidecarServer
from test_http import get_json, serving

VIDEO = "AAAAAAAAAAA"
STREAM = "https://rr1---sn-test.googlevideo.com/videoplayback?itag=18"
METADATA = {"duration": 12.5, "format_id": "18", "height": 360, "ext": "mp4",
            "protocol": "https", "vcodec": "avc1", "acodec": "mp4a"}


def output(stream=STREAM, **metadata):
    return (json.dumps(METADATA | metadata) + "\n" + stream + "\n").encode()


@pytest.fixture
def server(media):
    return SidecarServer(Config(port=0, token="test-token"), media=media)


def test_preview_format_and_cache(server, monkeypatch):
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        assert argv[0] == server.media.config.yt_dlp
        assert argv[-2:] == ["--", f"https://www.youtube.com/watch?v={VIDEO}"]
        assert "--get-url" in argv and "--print" in argv
        assert 0 < kwargs["timeout"] <= 30
        assert kwargs["cancel_event"] is not None
        return output()

    monkeypatch.setattr(server.media, "run", run)
    with serving(server) as base:
        first = get_json(base, "/preview", {"url": f"https://youtu.be/{VIDEO}"})
        second = get_json(base, "/preview", {"videoId": VIDEO, "maxHeight": 720})
        assert len(calls) == 1
        get_json(base, "/preview", {"videoId": VIDEO, "maxHeight": 360})
    assert len(calls) == 2
    assert first == {"videoId": VIDEO, "streamUrl": STREAM, "durationSec": 12.5,
                     "formatId": "18", "height": 360, "ext": "mp4", "expiresInSec": 240}
    assert 0 < second.pop("expiresInSec") <= first.pop("expiresInSec")
    assert first == second
    for argv, height in zip(calls, (720, 360)):
        selector = argv[argv.index("-f") + 1].split("/")
        combined = "[vcodec!=none][acodec!=none][protocol=https]"
        assert selector == [
            f"best[ext=mp4]{combined}[height<={height}]", f"best{combined}[height<={height}]",
            f"best[ext=mp4]{combined}", f"best{combined}",
        ]


@pytest.mark.parametrize("payload", [
    {}, {"videoId": None}, {"videoId": "too-short"}, {"videoId": VIDEO, "maxHeight": True},
    {"videoId": VIDEO, "maxHeight": 1081}, {"url": f"http://youtu.be/{VIDEO}"},
    {"url": f"https://example.org/watch?v={VIDEO}"},
    {"url": "https://www.youtube.com/playlist?list=ABC"},
    {"url": "https://www.youtube.com/@channel"},
    {"url": f"https://www.youtube.com/watch?v={VIDEO}&list=ABC"},
    {"url": f"https://youtu.be/{VIDEO}", "videoId": "BBBBBBBBBBB"},
])
def test_preview_rejects_invalid_requests(server, monkeypatch, payload):
    monkeypatch.setattr(server.media, "run", lambda *_args, **_kwargs: pytest.fail("unexpected extraction"))
    with serving(server) as base, pytest.raises(HTTPError) as caught:
        get_json(base, "/preview", payload)
    assert caught.value.code == 400 and json.load(caught.value)["code"] == "BAD_REQUEST"


@pytest.mark.parametrize(("response", "code", "status"), [
    (b"", "INGEST_UNAVAILABLE", 400),
    (output("https://googlevideo.com.evil.test/videoplayback"), "INGEST_UNAVAILABLE", 400),
    (output("https://user@rr1.googlevideo.com/videoplayback"), "INGEST_UNAVAILABLE", 400),
    (output(STREAM + "\n" + STREAM), "INGEST_UNAVAILABLE", 400),
    (output(acodec="none"), "INGEST_UNAVAILABLE", 400),
    (output(protocol="m3u8_native"), "INGEST_UNAVAILABLE", 400),
    (CommandFailed("Trace line 4292\nERROR: Requested format is not available"), "INGEST_UNAVAILABLE", 400),
    (CommandFailed("Sign in to confirm"), "INGEST_UNAVAILABLE", 400),
    (SidecarError("PROCESS_TIMEOUT", "deadline"), "INGEST_NETWORK", 400),
    (CommandFailed("HTTP Error 429: Too Many Requests"), "INGEST_RATE_LIMITED", 429),
])
def test_preview_maps_failures(server, monkeypatch, response, code, status):
    def run(*args, **kwargs):
        if isinstance(response, Exception):
            raise response
        return response

    monkeypatch.setattr(server.media, "run", run)
    with serving(server) as base, pytest.raises(HTTPError) as caught:
        get_json(base, "/preview", {"videoId": VIDEO})
    assert caught.value.code == status and json.load(caught.value)["code"] == code


def test_preview_requires_native_authentication(server):
    with serving(server) as base:
        for headers in ({"X-Internal-Token": "wrong"},
                        {"Host": "example.org", "X-Internal-Token": "test-token"},
                        {"Origin": "", "X-Internal-Token": "test-token"}):
            with pytest.raises(HTTPError) as caught:
                urlopen(Request(base + "/preview", data=b"{}",
                                headers={"Content-Type": "application/json"} | headers), timeout=5)
            assert caught.value.code == 401


def test_preview_cancel_before_extraction(server, monkeypatch):
    monkeypatch.setattr(server.media, "run", lambda *_args, **_kwargs: pytest.fail("unexpected extraction"))
    stopped = Event()
    stopped.set()
    with serving(server), pytest.raises(SidecarError) as caught:
        server.preview.resolve({"videoId": VIDEO}, stopped)
    assert caught.value.code == "CANCELLED"


def test_preview_bounds_concurrency_without_blocking_health(server, monkeypatch):
    entered, release = Event(), Event()
    lock = Lock()
    peak = active = 0

    def run(*args, **kwargs):
        nonlocal peak, active
        with lock:
            active += 1
            peak = max(peak, active)
            if active == 3:
                entered.set()
        try:
            assert release.wait(4)
            return output()
        finally:
            with lock:
                active -= 1

    monkeypatch.setattr(server.media, "run", run)
    monkeypatch.setattr(server.media, "available", lambda: True)
    with serving(server) as base, ThreadPoolExecutor(max_workers=5) as pool:
        requests = [pool.submit(get_json, base, "/preview", {"videoId": f"{i:011}"}) for i in range(5)]
        try:
            assert entered.wait(2)
            assert get_json(base, "/health")["status"] == "ok"
        finally:
            release.set()
        assert all(request.result()["streamUrl"] == STREAM for request in requests)
    assert peak == 3


def test_preview_signed_url_cache_lifetime(server, monkeypatch):
    from docuvideo_sidecar.pipeline import preview

    clock, calls = [100], []
    monkeypatch.setattr(preview, "monotonic", lambda: clock[0])
    monkeypatch.setattr(preview, "time", lambda: clock[0] + 1000)

    def run(*args, **kwargs):
        calls.append(1)
        return output(STREAM + f"&expire={clock[0] + 1060}")

    monkeypatch.setattr(server.media, "run", run)
    with serving(server):
        payload = {"videoId": VIDEO}
        assert server.preview.resolve(payload)["expiresInSec"] == 60
        clock[0] += 42
        assert server.preview.resolve(payload)["expiresInSec"] == 18
        clock[0] += 18
        assert server.preview.resolve(payload)["expiresInSec"] == 60
    assert len(calls) == 2


def test_preview_cancels_when_client_disconnects(server, monkeypatch):
    started, cancelled = Event(), Event()

    def run(*args, cancel_event, **kwargs):
        started.set()
        assert cancel_event.wait(2)
        cancelled.set()
        check_cancel(cancel_event)

    monkeypatch.setattr(server.media, "run", run)
    with serving(server) as base:
        address = urlsplit(base)
        body = json.dumps({"videoId": VIDEO}).encode()
        with socket.create_connection((address.hostname, address.port), timeout=2) as client:
            client.sendall((f"POST /preview HTTP/1.1\r\nHost: {address.netloc}\r\n"
                            "X-Internal-Token: test-token\r\nContent-Type: application/json\r\n"
                            f"Content-Length: {len(body)}\r\n\r\n").encode() + body)
            assert started.wait(2)
        assert cancelled.wait(2)


@pytest.mark.parametrize("default_result", [b"", CommandFailed("Requested format is not available")])
def test_preview_falls_back_to_android_with_remaining_budget(server, monkeypatch, default_result):
    from docuvideo_sidecar.pipeline import preview

    clock, calls = [100], []
    monkeypatch.setattr(preview, "monotonic", lambda: clock[0])

    def run(argv, *, timeout, **kwargs):
        calls.append((argv, timeout))
        if len(calls) == 1:
            assert "--extractor-args" not in argv
            clock[0] += 9
            if isinstance(default_result, Exception):
                raise default_result
            return default_result
        assert argv[argv.index("--extractor-args") + 1] == "youtube:player_client=android"
        assert argv[argv.index("-f") + 1].endswith("/18[vcodec!=none][acodec!=none][protocol=https]")
        return output()

    monkeypatch.setattr(server.media, "run", run)
    with serving(server) as base:
        assert get_json(base, "/preview", {"videoId": VIDEO})["streamUrl"] == STREAM
        assert get_json(base, "/preview", {"videoId": VIDEO})["formatId"] == "18"
    assert [timeout for _, timeout in calls] == [30, 21]
