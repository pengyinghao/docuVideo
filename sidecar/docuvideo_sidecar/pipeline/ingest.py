import fcntl
import hashlib
import json
import random
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from ..contracts import local_file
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
    status = str(rights.get("status", "")).upper()
    require(status in ("AUTHORIZED", "OWNED", "LICENSED", "CC")
            and rights.get("evidenceRef") and rights.get("scopeApproved") is True
            and rights.get("validNow") is True,
            "Applicable, current use authorization is required", "RIGHTS_BLOCKED")
    if platform:
        require(rights.get("platformPathApproved") is True,
                "Platform acquisition path requires approval", "RIGHTS_BLOCKED")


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

    def _run(self, url, args, cancel_event, on_line=None):
        try:
            return self.media.run([
                self.media.config.yt_dlp, "--ignore-config", "--no-cache-dir",
                "--no-playlist", "--no-write-subs", "--no-write-auto-subs",
                "--no-write-info-json", "--no-write-description", "--no-write-thumbnail",
                "--socket-timeout", "15", "--retries", "0", "--fragment-retries", "0",
                "--extractor-retries", "0",
                *args, "--", url,
            ], cancel_event=cancel_event, on_line=on_line, missing_code="YTDLP_NOT_FOUND",
                timeout=self.timeout)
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

    def download(self, url, dest, progress_cb=None, cancel_event=None, *, rights,
                 known_fingerprints=(), known_source_ids=(), resume_identity=None):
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
        checkpoint.mkdir(exist_ok=True)
        with (checkpoint / "active").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                require(False, "Acquisition already running for destination", "INVALID_TRANSITION")
            return self._download(url, dest, checkpoint, progress_cb, cancel_event,
                                  known_fingerprints, resume_identity)

    def _download(self, url, dest, checkpoint, progress, cancel, known, resume_identity):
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
                # The core can supply a validated Range/validator snapshot. A signed
                # URL change or an unverified Range path invalidates the checkpoint.
                resumable = (
                    isinstance(resume_identity, dict) and resume_identity.get("rangeSupported") is True
                    and resume_identity.get("validator")
                    and resume_identity.get("sourceUrl") == url
                    and resume_identity.get("formatId") == info["format_id"]
                )
                identity = hashlib.sha256(json.dumps([
                    url, info["url"], info["format_id"], info.get("filesize"), resume_identity,
                ], sort_keys=True).encode()).hexdigest()
                if not resumable or not marker.exists() or marker.read_text() != identity:
                    for item in checkpoint.glob("video*"):
                        item.unlink()
                marker.write_text(identity)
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
                        "-c:v", "copy", "-map_metadata", "-1", "-map_chapters", "-1", str(cleaned),
                    ], cancel_event=cancel)
                    # Hash the acquired bytes: remuxer-generated container IDs can vary.
                    digest = fingerprint(staged, cancel)
                    require(digest not in known, "Duplicate media fingerprint", "DUPLICATE_ASSET")
                    media = self.media.validate_video(cleaned, cancel)
                    check_cancel(cancel)
                    publish_file(cleaned, dest)
                staged.unlink()
                marker.unlink()
                return self._result(dest, digest, media)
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
        digest = fingerprint(path, cancel_event)
        require(digest not in known_fingerprints, "Duplicate media fingerprint", "DUPLICATE_ASSET")
        dest = Path(dest).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=dest.parent) as work:
            staged = Path(work) / dest.name
            with path.open("rb") as source, staged.open("wb") as target:
                while data := source.read(1024 * 1024):
                    check_cancel(cancel_event)
                    target.write(data)
            check_cancel(cancel_event)
            publish_file(staged, dest)
        return self._result(dest, digest, media)

    @staticmethod
    def _result(dest, digest, media):
        return {"materialStatus": "ready", "filePath": str(dest), "fingerprint": digest,
                "durationSec": media["duration"], "metadata": media}
