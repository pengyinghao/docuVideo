"""Resolve short-lived YouTube preview URLs without downloading media."""
import json
import re
from collections import OrderedDict
from threading import BoundedSemaphore, Lock
from time import monotonic, time
from urllib.parse import parse_qs, urlsplit

from ..errors import SidecarError, require
from ..runner import check_cancel
from .ingest import canonical_url

VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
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
                   and (host.endswith(".googlevideo.com") or host in {"youtube.com", "www.youtube.com"})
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
    return result, ttl


class PreviewResolver:
    def __init__(self, ingest):
        self.ingest = ingest
        self.slots = BoundedSemaphore(3)
        self.lock = Lock()
        self.cache = OrderedDict()

    def _cached(self, key):
        with self.lock:
            if key in self.cache:
                expires, result = self.cache[key]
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
            result, ttl = self._extract(video_id, height, deadline, cancel)
            with self.lock:
                self.cache[key] = monotonic() + ttl, result
                self.cache.move_to_end(key)
                if len(self.cache) > 64:
                    self.cache.popitem(last=False)
            return result | {"expiresInSec": int(ttl)}
        finally:
            self.slots.release()


    def _extract(self, video_id, height, deadline, cancel):
        combined = "[vcodec!=none][acodec!=none][protocol=https]"
        mp4, other = "best[ext=mp4]" + combined, "best" + combined
        capped = (f"{mp4}[height<={height}]", f"{other}[height<={height}]")
        for client in (None, "android"):
            check_cancel(cancel)
            remaining = deadline - monotonic()
            require(remaining > 0, "YouTube preview timed out", "INGEST_NETWORK")
            selector = "/".join((*capped, mp4, other) if client is None else (*capped, "18" + combined))
            args = ["-f", selector, "--get-url", "--print",
                    "%(.{duration,format_id,height,ext,protocol,vcodec,acodec})j"]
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
                if client:
                    raise SidecarError(UNAVAILABLE, "YouTube preview unavailable") from exc
