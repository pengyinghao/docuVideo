"""Resolve short-lived YouTube preview URLs without downloading media."""
import json
import re
from collections import OrderedDict
from http.client import HTTPException
from secrets import token_hex
from threading import BoundedSemaphore, Lock
from time import monotonic, time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from ..callback import NoRedirect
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


def open_stream(url, headers, method):
    return build_opener(ProxyHandler({}), NoRedirect()).open(
        Request(url, headers=headers, method=method), timeout=10)


def proxy_stream(handler, stream, byte_range):
    url, headers = stream
    if byte_range is not None:
        if len(byte_range) > 128 or not re.fullmatch(r"bytes=(?:[0-9]+-[0-9]*|-[0-9]+)", byte_range):
            handler._send(416, "text/plain", b"Invalid byte range")
            return
        headers = headers | {"Range": byte_range}
    try:
        upstream = open_stream(url, headers, handler.command)
    except HTTPError as exc:
        status = exc.code
        exc.close()
        handler._send(404 if status in {404, 410} else 502, "text/plain", b"Preview stream unavailable")
        return
    except (URLError, OSError, HTTPException, ValueError):
        handler._send(502, "text/plain", b"Preview stream unavailable")
        return

    with upstream:
        if upstream.status not in {200, 206}:
            handler._send(502, "text/plain", b"Preview stream unavailable")
            return
        handler.close_connection = True
        handler.send_response(upstream.status)
        for name in RESPONSE_HEADERS:
            value = upstream.headers.get(name)
            if value and value.isprintable():
                handler.send_header(name, value)
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Access-Control-Allow-Origin", "*")
        handler.send_header("Connection", "close")
        handler.end_headers()
        if handler.command == "GET":
            try:
                while chunk := upstream.read(64 * 1024):
                    handler.wfile.write(chunk)
            except (OSError, HTTPException):
                # Headers are already sent. Closing both connections ends a truncated transfer.
                pass
