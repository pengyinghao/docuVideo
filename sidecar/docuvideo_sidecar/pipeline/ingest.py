import fcntl
import hashlib
import json
import random
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener
from urllib.parse import parse_qs, urlsplit

from ..callback import NoRedirect
from ..contracts import local_file, validate_id
from ..errors import SidecarError, require
from ..media.ffmpeg import publish_file
from ..runner import CommandFailed, check_cancel


def canonical_url(url):
    parsed = urlsplit(url)
    require(parsed.scheme == "https" and not parsed.username and not parsed.password
            and parsed.port in (None, 443), "Expected a public HTTPS YouTube link")
    if parsed.hostname == "youtu.be":
        video_id = parsed.path.strip("/")
    elif parsed.hostname in ("youtube.com", "www.youtube.com", "m.youtube.com"):
        if parsed.path == "/watch":
            video_id = parse_qs(parsed.query).get("v", [""])[0]
        else:
            match = re.fullmatch(r"/(?:shorts|live|embed)/([^/]+)/?", parsed.path)
            video_id = match[1] if match else ""
    else:
        video_id = ""
    require(re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id), "Invalid YouTube video URL")
    return f"https://www.youtube.com/watch?v={video_id}"


def fingerprint(path, cancel_event=None):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        while data := stream.read(1024 * 1024):
            check_cancel(cancel_event)
            digest.update(data)
    return digest.hexdigest()


def validate_rights(rights, *, platform=False):
    require(isinstance(rights, dict), "Authorization snapshot required", "RIGHTS_BLOCKED")
    status = rights.get("status")
    evidence = rights.get("evidenceRef")
    require(isinstance(status, str) and status.upper() in ("AUTHORIZED", "OWNED", "LICENSED", "CC")
            and isinstance(evidence, str) and evidence.strip() and rights.get("scopeApproved") is True
            and rights.get("validNow") is True,
            "Applicable, current use authorization is required", "RIGHTS_BLOCKED")
    if platform:
        require(rights.get("platformPathApproved") is True,
                "Platform acquisition path requires approval", "RIGHTS_BLOCKED")


def resource_validator(url):
    """Probe signed YouTube media URLs without forwarding credentials or following redirects."""
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname
            or not parsed.hostname.endswith(".googlevideo.com") or parsed.port not in (None, 443)
            or parsed.username or parsed.password):
        return None
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(
            Request(url, method="HEAD"), timeout=3,
        ) as response:
            return response.headers.get("ETag") or response.headers.get("Last-Modified")
    except (URLError, OSError):
        return None


def checkpoint_record(marker):
    try:
        record = json.loads(marker.read_text())
    except (FileNotFoundError, ValueError):
        return {}
    return record if isinstance(record, dict) else {}


def classify(stderr):
    message = stderr.lower()
    if any(term in message for term in ("429", "rate limit", "too many requests")):
        details = {"materialStatus": "waiting_upload"}
        retry_after = re.search(r"retry-after\s*[:=]\s*(\d+)", message)
        if retry_after:
            details["retryAfterSec"] = int(retry_after[1])
        return SidecarError("INGEST_RATE_LIMITED", "Source rate limited", details)
    if any(term in message for term in ("sign in", "login", "cookies", "private video")):
        return SidecarError("INGEST_LOGIN_REQUIRED", "Source requires authorized local import",
                            {"materialStatus": "waiting_upload"})
    if any(term in message for term in ("403", "404", "drm", "not available", "unavailable",
                                        "requested format", "unsupported", "removed")):
        return SidecarError("INGEST_UNAVAILABLE", "Video-only source unavailable",
                            {"materialStatus": "waiting_upload"})
    if any(term in message for term in ("no space left", "disk full")):
        return SidecarError("DISK_FULL", "Insufficient space for media")
    if any(term in message for term in ("network", "timed out", "connection", "resolve host", "502", "503")):
        return SidecarError("INGEST_NETWORK", "Network acquisition failed", {"materialStatus": "failed"})
    return SidecarError("INGEST_FAILED", "Acquisition failed", {"materialStatus": "failed"})


class Ingest:
    def __init__(self, media, *, timeout=1800, attempts=4, max_bytes=None):
        self.media = media
        self.timeout = timeout
        self.attempts = attempts
        self.max_bytes = max_bytes

    def _run(self, url, args, cancel_event, on_line=None, *, timeout=None):
        try:
            return self.media.run([
                self.media.config.yt_dlp, "--ignore-config", "--no-cache-dir",
                "--no-playlist", "--no-write-subs", "--no-write-auto-subs",
                "--no-write-info-json", "--no-write-description", "--no-write-thumbnail",
                "--socket-timeout", "15", "--retries", "0", "--fragment-retries", "0",
                "--extractor-retries", "0",
                *args, "--", url,
            ], cancel_event=cancel_event, on_line=on_line, missing_code="YTDLP_NOT_FOUND",
                timeout=self.timeout if timeout is None else min(timeout, self.timeout))
        except CommandFailed as exc:
            raise classify(exc.stderr) from exc
        except SidecarError as exc:
            if exc.code == "PROCESS_TIMEOUT":
                raise classify("Connection timed out") from exc
            raise

    def parse_url(self, url, cancel_event=None):
        url = canonical_url(url)
        info = json.loads(self._run(url, ["--simulate", "--dump-single-json"], cancel_event))
        return {key: info.get(key) for key in (
            "id", "title", "duration", "thumbnail", "uploader", "license", "width", "height",
        )} | {"sourceUrl": url}

    def search(self, query, limit=10, *, project_id=None, cancel_event=None):
        require(isinstance(query, str) and 0 < len(query.strip()) <= 200
                and all(char.isprintable() for char in query.strip()), "Invalid search query")
        require(type(limit) is int and 1 <= limit <= 20, "limit must be an integer from 1 to 20")
        if project_id is not None:
            validate_id(project_id, "projectId")
        try:
            raw = self._run(f"ytsearch{limit}:{query.strip()}", [
                "--yes-playlist", "--simulate", "--flat-playlist",
                "--print", "%(.{id,title,duration,thumbnail,channel,uploader})j",
            ], cancel_event, timeout=30)
            candidates, seen = [], set()
            for line in raw.splitlines():
                entry = json.loads(line)
                if not isinstance(entry, dict):
                    continue
                identifier = entry.get("id")
                if not isinstance(identifier, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", identifier):
                    continue
                if identifier in seen:
                    continue
                seen.add(identifier)
                title = entry.get("title")
                uploader = entry.get("uploader") or entry.get("channel")
                duration = entry.get("duration")
                thumbnail = entry.get("thumbnail")
                candidates.append({
                    "id": identifier, "title": title[:300] if isinstance(title, str) else None,
                    "uploader": uploader[:200] if isinstance(uploader, str) else None,
                    "durationSec": duration if type(duration) in (int, float) and 0 <= duration <= 1e9 else None,
                    "thumbnail": thumbnail if isinstance(thumbnail, str) and re.fullmatch(
                        r"https://[A-Za-z0-9-]+\.ytimg\.com/[^\s]{1,1024}", thumbnail
                    ) else f"https://i.ytimg.com/vi/{identifier}/hqdefault.jpg",
                    "webpageUrl": f"https://www.youtube.com/watch?v={identifier}",
                    "rightsStatus": "unknown",
                })
                if len(candidates) == limit:
                    break
        except ValueError as exc:
            raise classify("") from exc
        except SidecarError as exc:
            if exc.code == "INGEST_LOGIN_REQUIRED":
                raise classify("unavailable") from exc
            raise
        return {"candidates": candidates}

    def download(self, url, dest, progress_cb=None, cancel_event=None, *, rights,
                 known_fingerprints=(), known_source_ids=(), resume_identity=None,
                 known_raw_fingerprints=()):
        from threading import Event

        validate_rights(rights, platform=True)
        cancel_event = cancel_event or Event()
        url = canonical_url(url)
        require(url.rsplit("=", 1)[-1] not in known_source_ids, "Duplicate source", "DUPLICATE_ASSET")
        dest = Path(dest).resolve()
        require(dest.suffix.lower() == ".mkv", "Downloaded picture destination must be MKV")
        require(not dest.exists(), "Destination exists", "INVALID_TRANSITION")
        dest.parent.mkdir(parents=True, exist_ok=True)
        checkpoint = dest.with_name(f".{dest.name}.download")
        require(not checkpoint.is_symlink(), "Unsafe acquisition checkpoint", "PATH_FORBIDDEN")
        checkpoint.mkdir(exist_ok=True)
        require(not any(item.is_symlink() for item in checkpoint.iterdir()),
                "Unsafe acquisition checkpoint contents", "PATH_FORBIDDEN")
        with (checkpoint / "active").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                require(False, "Acquisition already running for destination", "INVALID_TRANSITION")
            return self._download(url, dest, checkpoint, progress_cb, cancel_event,
                                  known_fingerprints, resume_identity, known_raw_fingerprints)

    def _download(self, url, dest, checkpoint, progress, cancel, known, resume_identity, known_raw):
        marker, staged = checkpoint / "identity", checkpoint / "video"
        selector = ["-f", "bestvideo[acodec=none][protocol=https]"]
        size_options = []
        if self.max_bytes is not None:
            selector = ["-f", "worstvideo[acodec=none][protocol=https]"]
            size_options = ["--max-filesize", str(self.max_bytes)]
        for attempt in range(self.attempts):
            try:
                check_cancel(cancel)
                info = json.loads(self._run(url, [*selector, "--simulate", "--dump-single-json"], cancel))
                require(info.get("url") and info.get("format_id") and info.get("acodec") == "none",
                        "Video-only direct format unavailable", "INGEST_UNAVAILABLE")
                size = info.get("filesize")
                if self.max_bytes is not None:
                    require(type(size) is int and 0 < size <= self.max_bytes,
                            "A known video-only size within the smoke-test limit is required",
                            "INGEST_SIZE_LIMIT")
                expected = resume_identity.get("validator") if isinstance(resume_identity, dict) else None
                resumable = (
                    isinstance(expected, str) and bool(expected)
                    and resume_identity.get("rangeSupported") is True
                    and resume_identity.get("sourceUrl") == url
                    and resume_identity.get("formatId") == info["format_id"]
                )
                actual = resource_validator(info["url"]) if resumable else None
                recorded = checkpoint_record(marker)
                recorded_validator = recorded.get("validator")
                verified = bool(actual and actual == expected
                                and recorded_validator in (None, actual))
                mismatch = bool((actual and not verified)
                                or (recorded_validator and recorded_validator != expected))
                identity = [url, info["url"], info["format_id"], info.get("filesize"), expected]
                if not resumable or mismatch or recorded.get("identity") != identity:
                    for item in checkpoint.glob("video*"):
                        item.unlink()
                marker.write_text(json.dumps({"identity": identity, "validator": actual or (
                    recorded_validator if recorded.get("identity") == identity else None
                )}))
                require(re.fullmatch(r"[A-Za-z0-9_.-]+", info["format_id"]), "Invalid video format")

                def on_line(line):
                    match = re.fullmatch(r"transfer:\s*([\d.]+)%", line)
                    if progress and match:
                        progress("download", min(99, float(match[1])), "Receiving picture stream")

                if not staged.exists():
                    self._run(url, [
                        "-f", info["format_id"] + "[acodec=none][protocol=https]",
                        *size_options, "-c", "--newline", "--progress",
                        "--progress-template", "download:transfer:%(progress._percent_str)s",
                        "-o", str(staged).replace("%", "%%"),
                    ], cancel, on_line)
                media = self.media.validate_video(staged, cancel)
                require(not media["hasAudio"], "Retrieved file contains an audio stream", "INVALID_MEDIA")
                # Strip container metadata and any ancillary tracks before publication.
                with TemporaryDirectory(dir=checkpoint) as work:
                    cleaned = Path(work) / "picture.mkv"
                    self.media.ffmpeg([
                        *self.media.local_input(staged), "-map", f"0:{media['videoStreamIndex']}",
                        "-c:v", "copy", "-fflags", "+bitexact", "-map_metadata", "-1",
                        "-map_chapters", "-1", str(cleaned),
                    ], cancel_event=cancel)
                    raw_digest = fingerprint(staged, cancel)
                    digest = fingerprint(cleaned, cancel)
                    require(digest not in known and raw_digest not in known_raw,
                            "Duplicate media fingerprint", "DUPLICATE_ASSET")
                    media = self.media.validate_video(cleaned, cancel)
                    check_cancel(cancel)
                    publish_file(cleaned, dest)
                staged.unlink()
                marker.unlink()
                return self._result(dest, digest, media, raw_digest, verified) | {
                    "sourceId": url.rsplit("=", 1)[-1], "validator": actual,
                }
            except SidecarError as exc:
                if exc.code in ("INGEST_NETWORK", "INGEST_RATE_LIMITED") and attempt + 1 < self.attempts:
                    retry_after = (exc.detail or {}).get("retryAfterSec", 0)
                    if retry_after > 60:
                        raise
                    cancel.wait(max(retry_after, 2 ** attempt + random.uniform(0, 0.3)))
                    continue
                if exc.code in ("DUPLICATE_ASSET", "INVALID_MEDIA"):
                    for item in checkpoint.glob("video*"):
                        item.unlink()
                    marker.unlink(missing_ok=True)
                raise

    def import_local(self, path, dest, *, rights, known_fingerprints=(), cancel_event=None):
        validate_rights(rights)
        path = local_file(path)
        media = self.media.validate_video(path, cancel_event)
        dest = Path(dest).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=dest.parent) as work:
            staged = Path(work) / dest.name
            with path.open("rb") as source, staged.open("wb") as target:
                while data := source.read(1024 * 1024):
                    check_cancel(cancel_event)
                    target.write(data)
            digest = fingerprint(staged, cancel_event)
            require(digest not in known_fingerprints, "Duplicate media fingerprint", "DUPLICATE_ASSET")
            check_cancel(cancel_event)
            publish_file(staged, dest)
        return self._result(dest, digest, media, raw_digest=digest)

    @staticmethod
    def _result(dest, digest, media, raw_digest=None, validator_verified=False):
        return {"materialStatus": "ready", "filePath": str(dest), "fingerprint": digest,
                "rawFingerprint": raw_digest, "publishedFingerprint": digest,
                "durationSec": media["duration"], "validatorVerified": validator_verified,
                "metadata": media | {"rawFingerprint": raw_digest,
                                     "publishedFingerprint": digest,
                                     "validatorVerified": validator_verified}}
