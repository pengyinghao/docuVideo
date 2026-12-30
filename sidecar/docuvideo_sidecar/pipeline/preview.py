"""Resolve short-lived YouTube preview URLs without downloading media."""
import json
import re
from collections import OrderedDict
from http.client import HTTPException
from secrets import token_hex
from threading import BoundedSemaphore, Lock
from time import monotonic, time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urljoin, urlsplit

import requests
from requests.adapters import HTTPAdapter

from ..errors import SidecarError, require
from ..runner import check_cancel
from .ingest import canonical_url

VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
STREAM_ID = re.compile(r"[0-9a-f]{32}")
SAFARI_UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
             "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")
REQUEST_HEADERS = {"User-Agent", "Accept", "Accept-Language", "Referer", "Origin"}
RESPONSE_HEADERS = ("Content-Type", "Content-Range", "Content-Length", "Accept-Ranges", "ETag", "Last-Modified")
TTL = 240
REQUEST_TIMEOUT = 30
UNAVAILABLE = "INGEST_UNAVAILABLE"


def preview_id(payload):
    video_id = payload.get("videoId")
    if "videoId" in payload:
        require(isinstance(video_id, str) and VIDEO_ID.fullmatch(video_id), "Invalid videoId")
    if "url" in payload:
        canonical = canonical_url(payload["url"])
        query = parse_qs(urlsplit(payload["url"]).query, keep_blank_values=True)
        require("list" not in query and len(query.get("v", [])) <= 1,
                "Expected a single YouTube video URL")
        url_id = canonical.rsplit("=", 1)[1]
        require(video_id is None or url_id == video_id, "url and videoId must identify the same video")
        video_id = url_id
    require(video_id is not None, "url or videoId is required")
    return video_id


def stream_result(raw, video_id):
    try:
        metadata, stream = raw.decode().splitlines()
        info = json.loads(metadata)
        url = urlsplit(stream)
        host = url.hostname or ""
        allowed = (url.scheme == "https" and url.port in (None, 443)
                   and url.username is None and url.password is None
                   and host.endswith(".googlevideo.com")
                   and url.path and all("!" <= char <= "~" for char in stream)
                   and not url.path.lower().endswith((".m3u8", ".mpd")))
        expires = parse_qs(url.query).get("expire", [])
        ttl = min(TTL, int(expires[0]) - time()) if expires else TTL
    except (ValueError, OverflowError) as exc:
        raise SidecarError(UNAVAILABLE, "Invalid YouTube stream response") from exc
    require(allowed and ttl > 0 and isinstance(info, dict)
            and info.get("protocol") == "https"
            and all(isinstance(info.get(codec), str) and info[codec] not in {"", "none"}
                    for codec in ("vcodec", "acodec")),
            "No playable progressive YouTube stream available", UNAVAILABLE)
    result = {"videoId": video_id, "streamUrl": stream}
    if type(info.get("duration")) in (int, float) and 0 <= info["duration"] < float("inf"):
        result["durationSec"] = info["duration"]
    if type(info.get("height")) is int and info["height"] > 0:
        result["height"] = info["height"]
    for source, target in (("format_id", "formatId"), ("ext", "ext")):
        if isinstance(info.get(source), str) and info[source]:
            result[target] = info[source]
    raw_headers = info.get("http_headers")
    headers = {"User-Agent": SAFARI_UA}
    if isinstance(raw_headers, dict):
        for key in REQUEST_HEADERS:
            value = raw_headers.get(key)
            if isinstance(value, str) and value and value.isascii() and value.isprintable():
                headers[key] = value
    return result, ttl, headers


class PreviewResolver:
    def __init__(self, ingest, port):
        self.ingest = ingest
        self.port = port
        self.slots = BoundedSemaphore(3)
        self.lock = Lock()
        self.cache = OrderedDict()

    def _cached(self, key):
        with self.lock:
            if key in self.cache:
                expires, result, _, _ = self.cache[key]
                remaining = expires - monotonic()
                if remaining > 0:
                    self.cache.move_to_end(key)
                    return result | {"expiresInSec": int(remaining)}
                del self.cache[key]
        return None

    def resolve(self, payload, cancel=None):
        video_id = preview_id(payload)
        height = payload.get("maxHeight", 720)
        require(type(height) is int and 60 <= height <= 1080, "maxHeight must be an integer from 60 to 1080")
        check_cancel(cancel)
        key = video_id, height
        if cached := self._cached(key):
            return cached

        deadline = monotonic() + REQUEST_TIMEOUT
        while not self.slots.acquire(timeout=0.05):
            check_cancel(cancel)
            require(monotonic() < deadline, "YouTube preview timed out", "INGEST_NETWORK")
        try:
            check_cancel(cancel)
            if cached := self._cached(key):
                return cached
            result, ttl, headers = self._extract(video_id, height, deadline, cancel)
            with self.lock:
                if existing := self.cache.get(key):
                    expires, cached, _, _ = existing
                    if expires > monotonic():
                        self.cache.move_to_end(key)
                        return cached | {"expiresInSec": int(expires - monotonic())}
                stream_id = token_hex(16)
                result = result | {"proxyUrl": f"http://127.0.0.1:{self.port}/preview/stream/{stream_id}"}
                self.cache[key] = monotonic() + ttl, result, stream_id, headers
                self.cache.move_to_end(key)
                self._prune()
                if len(self.cache) > 64:
                    self.cache.popitem(last=False)
            return result | {"expiresInSec": int(ttl)}
        finally:
            self.slots.release()

    def _prune(self):
        now = monotonic()
        for key in [key for key, entry in self.cache.items() if entry[0] <= now]:
            del self.cache[key]

    def stream(self, stream_id):
        with self.lock:
            self._prune()
            for key, (_, result, identifier, headers) in self.cache.items():
                if identifier == stream_id:
                    self.cache.move_to_end(key)
                    return result["streamUrl"], headers
        return None

    def _extract(self, video_id, height, deadline, cancel):
        combined = "[vcodec!=none][acodec!=none][protocol=https]"
        mp4, other = "best[ext=mp4]" + combined, "best" + combined
        capped = (f"{mp4}[height<={height}]", f"{other}[height<={height}]")
        for client in (None, "android", "android_vr"):
            check_cancel(cancel)
            remaining = deadline - monotonic()
            require(remaining > 0, "YouTube preview timed out", "INGEST_NETWORK")
            selector = "/".join((*capped, mp4, other) if client is None else (*capped, "18" + combined))
            args = ["-f", selector, "--get-url", "--print",
                    "%(.{duration,format_id,height,ext,protocol,vcodec,acodec,http_headers})j"]
            if client:
                args.extend(["--extractor-args", f"youtube:player_client={client}"])
            try:
                raw = self.ingest._run(f"https://www.youtube.com/watch?v={video_id}", args,
                                       cancel, timeout=remaining)
                check_cancel(cancel)
                return stream_result(raw, video_id)
            except SidecarError as exc:
                if exc.code not in {"INGEST_LOGIN_REQUIRED", "INGEST_FAILED", UNAVAILABLE}:
                    raise
                if client == "android_vr":
                    raise SidecarError(UNAVAILABLE, "YouTube preview unavailable") from exc


class _RequestsStream:
    """Thin urllib-compatible streaming adapter over requests.Response."""

    def __init__(self, response):
        self._response = response
        self.status = response.status_code
        self.headers = response.headers
        self._iter = None

    def read(self, count=65536):
        if self._response.raw is None:
            return b""
        return self._response.raw.read(count, decode_content=False)

    def close(self):
        self._response.close()

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.close()
        return False


_SESSION = requests.Session()
_ADAPTER = HTTPAdapter(pool_connections=16, pool_maxsize=32)
_SESSION.mount("https://", _ADAPTER)
_SESSION.mount("http://", _ADAPTER)


def open_stream(url, headers, method):
    try:
        response = _SESSION.request(
            method, url, headers=headers, stream=True, allow_redirects=False, timeout=(10, 15),
        )
    except requests.RequestException as exc:
        raise URLError(str(exc)) from exc
    if response.status_code >= 300:
        status = response.status_code
        reason = response.reason or "HTTP error"
        resp_headers = response.headers
        response.close()
        raise HTTPError(url, status, reason, resp_headers, None)
    return _RequestsStream(response)


def open_stream_follow(url, headers, method, redirects=3):
    for _ in range(redirects + 1):
        try:
            return open_stream(url, headers, method)
        except HTTPError as exc:
            if 300 <= exc.code < 400:
                location = exc.headers.get("Location") if exc.headers else None
                exc.close()
                if not location:
                    raise SidecarError("INGEST_NETWORK", "Invalid redirect response") from None
                next_url = urljoin(url, location)
                parsed = urlsplit(next_url)
                host = parsed.hostname or ""
                if parsed.scheme != "https" or not (
                    host.endswith(".googlevideo.com") or host.endswith("youtube.com")
                ):
                    raise SidecarError("INGEST_NETWORK", "Unsafe preview redirect") from None
                url = next_url
                continue
            raise
    raise SidecarError("INGEST_NETWORK", "Too many preview redirects")


CHUNK_SIZE = 1024 * 1024  # googlevideo progressive URLs may 403 on large/whole-file Range requests
CONTENT_RANGE_RE = re.compile(r"bytes\s+(\d+)-(\d+)/(\d+)")


def parse_byte_range(value):
    if value is None:
        return None
    if len(value) > 128:
        raise ValueError("Invalid byte range")
    match = re.fullmatch(r"bytes=(?:([0-9]+)-([0-9]*)|-([0-9]+))", value)
    if not match:
        raise ValueError("Invalid byte range")
    if match.group(3) is not None:
        suffix = int(match.group(3))
        if suffix <= 0:
            raise ValueError("Invalid suffix range")
        return (None, None, suffix)  # (start, end, suffix)
    start = int(match.group(1))
    end = int(match.group(2)) if match.group(2) else None
    if end is not None and end < start:
        raise ValueError("Reversed range")
    return (start, end, None)


def content_range_bounds(headers):
    raw = headers.get("Content-Range") if headers else None
    if not isinstance(raw, str):
        return None, None, None
    match = CONTENT_RANGE_RE.fullmatch(raw.strip())
    if not match:
        return None, None, None
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def _send_stream_headers(handler, status, length, *, start=None, end=None, total=None,
                         content_type="video/mp4", upstream_headers=None):
    handler.close_connection = True
    handler.send_response(status)
    handler.send_header("Content-Type", content_type or "video/mp4")
    handler.send_header("Content-Length", str(length))
    handler.send_header("Accept-Ranges", "bytes")
    if status == 206 and start is not None and end is not None:
        range_value = f"bytes {start}-{end}/{total}" if total is not None else f"bytes {start}-{end}/*"
        handler.send_header("Content-Range", range_value)
    if upstream_headers:
        for name in ("ETag", "Last-Modified"):
            value = upstream_headers.get(name)
            if isinstance(value, str) and value and value.isprintable():
                handler.send_header(name, value)
    handler.send_header("Content-Disposition", 'inline; filename="preview.mp4"')
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Cross-Origin-Resource-Policy", "cross-origin")
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
    handler.send_header("Connection", "close")
    handler.end_headers()


def _error_response(handler, status):
    body = b"Invalid byte range" if status == 416 else b"Preview stream unavailable"
    handler.close_connection = True
    handler._send(status, "text/plain", body)


def _send_416(handler, total=None):
    body = b"Invalid byte range"
    handler.close_connection = True
    handler.send_response(416)
    handler.send_header("Content-Type", "text/plain")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Content-Range", f"bytes */{total if total is not None else '*'}")
    handler.send_header("Connection", "close")
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.end_headers()
    if handler.command != "HEAD":
        try:
            handler.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass


def _map_upstream_error(exc):
    status = exc.code
    exc.close()
    if status == 416:
        return 416
    return 404 if status in {404, 410} else 502


def _open_upstream(url, headers, method, byte_range):
    req_headers = dict(headers)
    if byte_range is not None:
        req_headers["Range"] = byte_range
    else:
        req_headers.pop("Range", None)
    upstream = open_stream_follow(url, req_headers, method)
    if upstream.status not in (200, 206):
        raise HTTPError(url, upstream.status, "unexpected upstream status", upstream.headers, None)
    return upstream


def _stream_bytes(handler, upstream, max_bytes, start_skip=0):
    """Stream at most `max_bytes` bytes from upstream to handler, skipping `start_skip` prefix bytes."""
    remaining = max_bytes
    skip = start_skip
    try:
        while remaining > 0 or skip > 0:
            chunk = upstream.read(min(64 * 1024, max(remaining, min(64 * 1024, skip))))
            if not chunk:
                break
            if skip:
                if len(chunk) <= skip:
                    skip -= len(chunk)
                    continue
                chunk = chunk[skip:]
                skip = 0
            piece = chunk[:remaining]
            handler.wfile.write(piece)
            handler.wfile.flush()
            remaining -= len(piece)
        return True
    except (BrokenPipeError, ConnectionResetError, OSError, HTTPException):
        return False


def _probe_total(url, base_headers, prefer_head):
    methods = ("HEAD", "GET") if prefer_head else ("GET",)
    last_err = None
    for idx, method in enumerate(methods):
        try:
            with _open_upstream(url, base_headers, method, "bytes=0-0") as probe:
                _, _, total = content_range_bounds(probe.headers)
                content_type = probe.headers.get("Content-Type") or "video/mp4"
                if total is None and probe.status == 200:
                    raw_len = probe.headers.get("Content-Length")
                    if raw_len and raw_len.isdigit() and int(raw_len) > 0:
                        total = int(raw_len)
                return total, content_type, dict(probe.headers.items())
        except HTTPError as exc:
            code = exc.code
            exc.close()
            if idx == 0 and len(methods) > 1 and code in (403, 405):
                continue
            last_err = 404 if code in {404, 410} else (416 if code == 416 else 502)
            break
        except (URLError, OSError, HTTPException, ValueError, SidecarError):
            last_err = 502
            break
    return None, None, last_err


def proxy_stream(handler, stream, byte_range):
    url, base_headers = stream
    try:
        parsed = parse_byte_range(byte_range)
    except ValueError:
        _send_416(handler)
        return

    # Fast path: a small bounded range (<= CHUNK_SIZE) can be forwarded directly in a single request.
    if parsed is not None and parsed[0] is not None and parsed[1] is not None:
        start, end, _ = parsed
        if end - start + 1 <= CHUNK_SIZE:
            try:
                upstream = _open_upstream(url, base_headers, handler.command, byte_range)
            except HTTPError as exc:
                status = _map_upstream_error(exc)
                if status == 416:
                    _send_416(handler)
                else:
                    _error_response(handler, status)
                return
            except (URLError, OSError, HTTPException, ValueError, SidecarError):
                _error_response(handler, 502)
                return
            with upstream:
                up_start, up_end, total = content_range_bounds(upstream.headers)
                content_type = upstream.headers.get("Content-Type") or "video/mp4"
                raw_length = upstream.headers.get("Content-Length")
                status = 206 if upstream.status == 206 else 200
                resp_start = up_start if up_start is not None else start
                resp_end = up_end if up_end is not None else end
                length = int(raw_length) if raw_length and raw_length.isdigit() else (resp_end - resp_start + 1)
                _send_stream_headers(handler, status, length, start=resp_start, end=resp_end,
                                     total=total if status == 206 else None, content_type=content_type,
                                     upstream_headers=upstream.headers)
                if handler.command == "GET":
                    try:
                        while chunk := upstream.read(64 * 1024):
                            handler.wfile.write(chunk)
                    except (OSError, HTTPException):
                        pass
            return

    is_head = handler.command == "HEAD"

    # HEAD or suffix Range (bytes=-N): probe total size first via 1-byte Range request.
    if is_head or (parsed is not None and parsed[2] is not None):
        total, content_type, meta = _probe_total(url, base_headers, prefer_head=is_head)
        if isinstance(meta, int):
            _error_response(handler, meta)
            return
        if total is None or total <= 0:
            _error_response(handler, 502)
            return
        if parsed is None:
            req_start, req_end, status = 0, total - 1, 200
        elif parsed[2] is not None:
            req_start, req_end, status = max(0, total - parsed[2]), total - 1, 206
        else:
            req_start, raw_end, _ = parsed
            req_end = min(raw_end, total - 1) if raw_end is not None else total - 1
            status = 206
        if req_start >= total:
            _send_416(handler, total)
            return
        length = req_end - req_start + 1
        if is_head:
            _send_stream_headers(handler, status, length, start=req_start, end=req_end,
                                 total=total, content_type=content_type, upstream_headers=meta)
            return
        # Suffix GET: stream sequentially in CHUNK_SIZE windows starting at req_start.
        pos = req_start
        first_end = min(pos + CHUNK_SIZE - 1, req_end)
        try:
            first_stream = _open_upstream(url, base_headers, "GET", f"bytes={pos}-{first_end}")
        except HTTPError as exc:
            _error_response(handler, _map_upstream_error(exc))
            return
        except (URLError, OSError, HTTPException, ValueError, SidecarError):
            _error_response(handler, 502)
            return
        with first_stream:
            _send_stream_headers(handler, status, length, start=req_start, end=req_end,
                                 total=total, content_type=content_type, upstream_headers=first_stream.headers)
            if not _stream_bytes(handler, first_stream, first_end - pos + 1):
                return
            pos = first_end + 1
    else:
        # GET whole-file, open-ended (bytes=start-), or large bounded Range (e.g. WKWebView bytes=0-7698870):
        # Fetch the first <=1MiB chunk directly to learn total size & begin streaming in 1 round-trip.
        req_start = 0 if parsed is None else parsed[0]
        raw_end = None if parsed is None else parsed[1]
        first_end_req = req_start + CHUNK_SIZE - 1
        if raw_end is not None:
            first_end_req = min(first_end_req, raw_end)
        try:
            first_stream = _open_upstream(url, base_headers, "GET", f"bytes={req_start}-{first_end_req}")
        except HTTPError as exc:
            status = _map_upstream_error(exc)
            if status == 416:
                _send_416(handler)
            else:
                _error_response(handler, status)
            return
        except (URLError, OSError, HTTPException, ValueError, SidecarError):
            _error_response(handler, 502)
            return

        with first_stream:
            up_start, up_end, total = content_range_bounds(first_stream.headers)
            content_type = first_stream.headers.get("Content-Type") or "video/mp4"
            if total is None and first_stream.status == 200:
                raw_len = first_stream.headers.get("Content-Length")
                if raw_len and raw_len.isdigit() and int(raw_len) > 0:
                    total = int(raw_len)
            if total is None or total <= 0:
                _error_response(handler, 502)
                return
            if req_start >= total:
                _send_416(handler, total)
                return
            req_end = min(raw_end, total - 1) if raw_end is not None else total - 1
            status = 200 if parsed is None else 206
            length = req_end - req_start + 1
            _send_stream_headers(handler, status, length, start=req_start, end=req_end,
                                 total=total, content_type=content_type, upstream_headers=first_stream.headers)
            if first_stream.status == 200:
                _stream_bytes(handler, first_stream, length, start_skip=req_start)
                return
            actual_first_end = min(up_end if up_end is not None else first_end_req, req_end)
            if not _stream_bytes(handler, first_stream, actual_first_end - req_start + 1):
                return
            pos = actual_first_end + 1

    # Stream remaining <=1MiB chunks sequentially.
    try:
        while pos <= req_end:
            chunk_end = min(pos + CHUNK_SIZE - 1, req_end)
            try:
                with _open_upstream(url, base_headers, "GET", f"bytes={pos}-{chunk_end}") as chunk_stream:
                    if not _stream_bytes(handler, chunk_stream, chunk_end - pos + 1):
                        return
            except (HTTPError, URLError, OSError, HTTPException, ValueError, SidecarError):
                return
            pos = chunk_end + 1
    except (BrokenPipeError, ConnectionResetError, OSError):
        return
