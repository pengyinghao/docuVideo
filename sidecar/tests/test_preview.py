import io
import json
import re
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
    assert re.fullmatch(re.escape(base) + r"/preview/stream/[0-9a-f]{32}", first["proxyUrl"])
    assert first["proxyUrl"] == second.pop("proxyUrl")
    first.pop("proxyUrl")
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


def test_preview_proxy_ranges_head_and_expiry(server, monkeypatch):
    from docuvideo_sidecar.pipeline import preview

    clock, calls = [100], []
    monkeypatch.setattr(preview, "monotonic", lambda: clock[0])
    monkeypatch.setattr(server.media, "run", lambda *_args, **_kwargs: output())

    class Upstream(io.BytesIO):
        status = 206
        headers = {"Content-Type": "video/mp4", "Content-Length": str(130_000),
                   "Content-Range": "bytes 0-129999/260000", "Accept-Ranges": "bytes",
                   "Last-Modified": "Wed, 30 Dec 2026 00:00:00 GMT", "ETag": '"preview"'}

        def read(self, count):
            assert count == 64 * 1024
            assert calls[-1][2] == "GET"
            return super().read(count)

    def open_stream(url, headers, method):
        upstream = Upstream(b"x" * 130_000)
        calls.append((url, headers, method, upstream))
        return upstream

    monkeypatch.setattr(preview, "open_stream", open_stream)
    with serving(server) as base:
        proxy = get_json(base, "/preview", {"videoId": VIDEO})["proxyUrl"]
        headers = {"Range": "bytes=0-129999", "Origin": "tauri://localhost"}
        with urlopen(Request(proxy, headers=headers), timeout=5) as response:
            assert response.status == 206
            assert response.headers["Content-Type"] == "video/mp4"
            assert response.headers["Content-Range"] == "bytes 0-129999/260000"
            assert response.headers["ETag"] == '"preview"'
            assert response.read() == b"x" * 130_000
        with urlopen(Request(proxy, headers={"Range": "bytes=4096-5119"}, method="HEAD"), timeout=5) as response:
            assert response.status == 206
            assert response.read() == b""
        for url, headers, status in [
            (proxy + "?url=https://example.org", {}, 404),
            (base + "/preview/stream/xyz", {}, 404),
            (proxy, {"Host": "example.org"}, 401),
            (proxy, {"Range": "bytes=1-4,8-9"}, 416),
        ]:
            with pytest.raises(HTTPError) as error:
                urlopen(Request(url, headers=headers), timeout=5)
            assert error.value.code == status
        clock[0] += 240
        with pytest.raises(HTTPError) as error:
            urlopen(proxy, timeout=5)
        assert error.value.code == 404 and not server.preview.cache
    assert [(url, headers["Range"], method) for url, headers, method, _ in calls] == [
        (STREAM, "bytes=0-129999", "GET"), (STREAM, "bytes=4096-5119", "HEAD")]
    assert all(headers["User-Agent"] == preview.SAFARI_UA and stream.closed
               for _, headers, _, stream in calls)


def test_preview_proxy_uses_shared_lru(server, monkeypatch):
    monkeypatch.setattr(server.media, "run", lambda *_args, **_kwargs: output())
    first = server.preview.resolve({"videoId": "00000000000"})["proxyUrl"]
    second = server.preview.resolve({"videoId": "00000000001"})["proxyUrl"]
    for i in range(2, 64):
        server.preview.resolve({"videoId": f"{i:011}"})
    identifier = lambda url: url.rsplit("/", 1)[1]
    assert server.preview.stream(identifier(first))
    server.preview.resolve({"videoId": "00000000064"})
    assert server.preview.stream(identifier(first))
    assert server.preview.stream(identifier(second)) is None
    assert len(server.preview.cache) == 64
    server.server_close()


@pytest.mark.parametrize(("upstream_status", "proxy_status"), [(302, 502), (403, 502), (404, 404)])
def test_proxy_maps_upstream_errors_without_exposing_url(server, monkeypatch, upstream_status, proxy_status):
    from docuvideo_sidecar.pipeline import preview

    monkeypatch.setattr(server.media, "run", lambda *_args, **_kwargs: output())

    def open_stream(url, headers, method):
        raise HTTPError(url, upstream_status, "failed", {}, io.BytesIO(STREAM.encode()))

    monkeypatch.setattr(preview, "open_stream", open_stream)
    with serving(server) as base:
        proxy = get_json(base, "/preview", {"videoId": VIDEO})["proxyUrl"]
        with pytest.raises(HTTPError) as error:
            urlopen(proxy, timeout=5)
        assert error.value.code == proxy_status
        assert error.value.read() == b"Preview stream unavailable"


def test_preview_can_resolve_progressive_mp4_with_android_vr(server, monkeypatch):
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        return output() if "youtube:player_client=android_vr" in argv else b""

    monkeypatch.setattr(server.media, "run", run)
    with serving(server) as base:
        assert get_json(base, "/preview", {"videoId": VIDEO})["streamUrl"] == STREAM
    assert len(calls) == 3
    assert "youtube:player_client=android" in calls[1]


def test_preview_proxy_chunks_large_wkwebview_requests_and_options(server, monkeypatch):
    from docuvideo_sidecar.pipeline import preview

    monkeypatch.setattr(server.media, "run", lambda *_args, **_kwargs: output())
    monkeypatch.setattr(preview, "CHUNK_SIZE", 1024)
    payload = bytes(i % 251 for i in range(2500))
    upstream_ranges = []

    class ChunkedUpstream(io.BytesIO):
        def __init__(self, data, start, end, total, status=206):
            super().__init__(data)
            self.status = status
            self.headers = {
                "Content-Type": "video/mp4",
                "Content-Length": str(len(data)),
                "Content-Range": f"bytes {start}-{end}/{total}",
                "Accept-Ranges": "bytes",
                "ETag": '"chunked-etag"',
            }

    def open_stream(url, headers, method):
        rng = headers.get("Range")
        upstream_ranges.append((method, rng))
        # Simulate googlevideo 403 on missing Range or Range > CHUNK_SIZE
        if not rng:
            raise HTTPError(url, 403, "forbidden", {}, io.BytesIO(b""))
        m = re.fullmatch(r"bytes=(\d+)-(\d+)", rng)
        assert m, f"expected bounded upstream range, got {rng}"
        start, end = int(m.group(1)), int(m.group(2))
        if end - start + 1 > 1024:
            raise HTTPError(url, 403, "range too large", {}, io.BytesIO(b""))
        if start >= len(payload):
            raise HTTPError(url, 416, "out of range", {}, io.BytesIO(b""))
        clamped_end = min(end, len(payload) - 1)
        data = b"" if method == "HEAD" else payload[start:clamped_end + 1]
        return ChunkedUpstream(data, start, clamped_end, len(payload))

    monkeypatch.setattr(preview, "open_stream", open_stream)
    with serving(server) as base:
        proxy = get_json(base, "/preview", {"videoId": VIDEO})["proxyUrl"]

        # CORS preflight OPTIONS
        with urlopen(Request(proxy, method="OPTIONS"), timeout=5) as resp:
            assert resp.status == 204
            assert resp.headers["Access-Control-Allow-Origin"] == "*"
            assert "Range" in resp.headers["Access-Control-Allow-Headers"]

        # WKWebView whole-file Range: bytes=0-2499 -> 3 chunks of <=1024 bytes
        upstream_ranges.clear()
        with urlopen(Request(proxy, headers={"Range": "bytes=0-2499"}), timeout=5) as resp:
            assert resp.status == 206
            assert resp.headers["Content-Range"] == "bytes 0-2499/2500"
            assert resp.headers["Content-Length"] == "2500"
            assert resp.headers["Accept-Ranges"] == "bytes"
            assert resp.headers["ETag"] == '"chunked-etag"'
            assert resp.headers["Cross-Origin-Resource-Policy"] == "cross-origin"
            assert resp.read() == payload
        assert upstream_ranges == [
            ("GET", "bytes=0-1023"),
            ("GET", "bytes=1024-2047"),
            ("GET", "bytes=2048-2499"),
        ]

        # Open-ended Range: bytes=1100-
        upstream_ranges.clear()
        with urlopen(Request(proxy, headers={"Range": "bytes=1100-"}), timeout=5) as resp:
            assert resp.status == 206
            assert resp.headers["Content-Range"] == "bytes 1100-2499/2500"
            assert resp.read() == payload[1100:]
        assert upstream_ranges == [("GET", "bytes=1100-2123"), ("GET", "bytes=2124-2499")]

        # Full GET without Range -> 200 OK via chunked upstream Range requests
        upstream_ranges.clear()
        with urlopen(Request(proxy), timeout=5) as resp:
            assert resp.status == 200
            assert resp.headers["Content-Length"] == "2500"
            assert resp.read() == payload
        assert len(upstream_ranges) == 3

        # Suffix Range: bytes=-400
        with urlopen(Request(proxy, headers={"Range": "bytes=-400"}), timeout=5) as resp:
            assert resp.status == 206
            assert resp.headers["Content-Range"] == "bytes 2100-2499/2500"
            assert resp.read() == payload[-400:]

        # HEAD without Range
        with urlopen(Request(proxy, method="HEAD"), timeout=5) as resp:
            assert resp.status == 200
            assert resp.headers["Content-Length"] == "2500"
            assert resp.read() == b""

        # Out-of-range -> 416
        with pytest.raises(HTTPError) as err:
            urlopen(Request(proxy, headers={"Range": "bytes=9999-"}), timeout=5)
        assert err.value.code == 416


def test_preview_proxy_follows_safe_redirect_and_blocks_unsafe(server, monkeypatch):
    from docuvideo_sidecar.pipeline import preview

    monkeypatch.setattr(server.media, "run", lambda *_args, **_kwargs: output())
    redirect_target = ["https://rr2---sn-alt.googlevideo.com/videoplayback?itag=18"]

    class OkStream(io.BytesIO):
        status = 206
        headers = {"Content-Type": "video/mp4", "Content-Length": "4",
                   "Content-Range": "bytes 0-3/100", "Accept-Ranges": "bytes"}

    def open_stream(url, headers, method):
        if url == STREAM:
            raise HTTPError(url, 302, "found", {"Location": redirect_target[0]}, io.BytesIO(b""))
        return OkStream(b"abcd")

    monkeypatch.setattr(preview, "open_stream", open_stream)
    with serving(server) as base:
        proxy = get_json(base, "/preview", {"videoId": VIDEO})["proxyUrl"]
        with urlopen(Request(proxy, headers={"Range": "bytes=0-3"}), timeout=5) as resp:
            assert resp.status == 206 and resp.read() == b"abcd"
        redirect_target[0] = "https://evil.example.org/video.mp4"
        with pytest.raises(HTTPError) as err:
            urlopen(Request(proxy, headers={"Range": "bytes=0-3"}), timeout=5)
        assert err.value.code == 502
