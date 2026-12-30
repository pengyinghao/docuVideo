import errno
import fcntl
import hashlib
import json
import os
import random
import re
import shutil
import stat
from pathlib import Path
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener
from urllib.parse import parse_qs, urlsplit

from ..callback import NoRedirect
from ..contracts import local_file, validate_id
from ..errors import SidecarError, require
from ..media.ffmpeg import publish_file
from ..lifecycle import staging_directory
from ..runner import CommandFailed, check_cancel
from .cache import ByteCache, file_revision

QUALITY_HEIGHT = {"720p": 720, "1080p": 1080, "4k": 2160}
QUALITY_ALIASES = {
    "720": "720p", "720p 省流": "720p",
    "1080": "1080p", "1080p(推荐)": "1080p", "1080p（推荐）": "1080p",
    "4k 超清": "4k", "2160p": "4k", "2160": "4k",
}

_fingerprints = ByteCache(16 * 1024, max_entries=256)


def normalize_quality(quality):
    require(isinstance(quality, str), "quality must be 720p, 1080p, 4k, or best")
    value = " ".join(quality.casefold().split())
    value = QUALITY_ALIASES.get(value, value)
    require(value == "best" or value in QUALITY_HEIGHT, "quality must be 720p, 1080p, 4k, or best")
    return value


def canonical_url(url):
    require(isinstance(url, str), "Expected a public HTTPS YouTube link")
    try:
        parsed = urlsplit(url)
        allowed = (parsed.scheme == "https" and not parsed.username and not parsed.password
                   and parsed.port in (None, 443))
    except ValueError:
        allowed = False
    require(allowed, "Expected a public HTTPS YouTube link")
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


HAN = re.compile(r"[㐀-䶿一-鿿豈-﫿𠀀-𲎯]")
KANA = re.compile(r"[ぁ-ゖァ-ヺㇰ-ㇿｦ-ﾝ]")


def chinese_text(value):
    return isinstance(value, str) and bool(HAN.search(value)) and not KANA.search(value)


def chinese_metadata(entry):
    tags = entry.get("tags")
    return any(chinese_text(entry.get(field)) for field in ("title", "channel", "uploader", "description")) or (
        isinstance(tags, list) and any(map(chinese_text, tags))
    )


def exclude_chinese_option(payload):
    value = payload.get("excludeChinese", True)
    require(type(value) is bool, "excludeChinese must be boolean")
    return value


def chinese_filter_summary(count):
    return {"excludedChineseCount": count, "notes": [f"Excluded {count} Chinese YouTube videos."]}


def min_duration_option(payload, default=600):
    value = payload.get("minDurationSec", default)
    require(type(value) is int and 0 <= value <= 10800,
            "minDurationSec must be an integer from 0 to 10800 (0 disables minimum duration)")
    return value


def min_duration_summary(count, min_duration):
    notes = []
    if count:
        label = f"{min_duration}s" if min_duration < 120 else f"{min_duration // 60}min"
        notes.append(f"Excluded {count} YouTube videos shorter than {label} or with unknown duration.")
    return {"excludedShortCount": count, "notes": notes}


def short_candidate(entry, min_duration):
    if not min_duration:
        return False
    duration = entry.get("duration")
    return (type(duration) not in (int, float) or duration < min_duration)


def search_exclusions(payload):
    ids, urls = payload.get("excludeIds", []), payload.get("excludeUrls", [])
    require(isinstance(ids, list) and all(isinstance(item, str)
            and re.fullmatch(r"[A-Za-z0-9_-]{11}", item) for item in ids),
            "excludeIds must be an array of YouTube video IDs")
    require(isinstance(urls, list), "excludeUrls must be an array of YouTube URLs")
    return frozenset(ids) | frozenset(canonical_url(url).rsplit("=", 1)[1] for url in urls)


def fingerprint(path, cancel_event=None):
    check_cancel(cancel_event)
    path = Path(path)
    revision = file_revision(path)
    cached = _fingerprints.get(revision)
    if cached is not None:
        return cached
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while data := stream.read(1024 * 1024):
            check_cancel(cancel_event)
            digest.update(data)
    value = digest.hexdigest()
    if file_revision(path) == revision:
        _fingerprints.put(revision, value, cancel_event)
    return value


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
    try:
        parsed = urlsplit(url)
        allowed = (parsed.scheme == "https" and parsed.hostname
                   and parsed.hostname.endswith(".googlevideo.com") and parsed.port in (None, 443)
                   and not parsed.username and not parsed.password)
    except ValueError:
        return None
    if not allowed:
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
    if "max-filesize" in message or "maximum file size" in message:
        return SidecarError("INGEST_SIZE_LIMIT", "Video exceeds the acquisition size limit")
    if re.search(r"\b429\b", message) or any(term in message for term in ("rate limit", "too many requests")):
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
        self.file_limit = max_bytes if max_bytes is not None else media.config.ingest_max_bytes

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
            if exc.code in ("PROCESS_TIMEOUT", "PROCESS_STALLED"):
                raise classify("Connection timed out") from exc
            raise

    def parse_url(self, url, cancel_event=None):
        url = canonical_url(url)
        info = self._metadata(self._run(url, ["--simulate", "--dump-single-json"], cancel_event))
        return {key: info.get(key) for key in (
            "id", "title", "duration", "thumbnail", "uploader", "license", "width", "height",
        )} | {"sourceUrl": url}

    @staticmethod
    def _metadata(raw):
        try:
            info = json.loads(raw)
            if isinstance(info, dict):
                return info
        except (ValueError, UnicodeError):
            pass
        raise SidecarError("INGEST_FAILED", "Invalid acquisition metadata")

    def _check_checkpoint_size(self, checkpoint):
        total = 0
        for item in checkpoint.iterdir():
            if not item.name.startswith("video"):
                continue
            info = item.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1,
                    "Unsafe acquisition checkpoint contents", "PATH_FORBIDDEN")
            total += info.st_size
            require(total <= self.file_limit, "Video exceeds the acquisition size limit", "INGEST_SIZE_LIMIT")


    def search(self, query, limit=10, *, project_id=None, cancel_event=None,
               excluded=frozenset(), timeout=30, exclude_chinese=True, report_ids=False,
               min_duration_sec=600):
        require(isinstance(query, str) and 0 < len(query.strip()) <= 200
                and all(char.isprintable() for char in query.strip()), "Invalid search query")
        require(type(limit) is int and 1 <= limit <= 20, "limit must be an integer from 1 to 20")
        require(type(min_duration_sec) is int and 0 <= min_duration_sec <= 10800,
                "minDurationSec must be an integer from 0 to 10800")
        require(not exclude_chinese or not chinese_text(query),
                "Use a non-Chinese search query or set excludeChinese to false")
        if project_id is not None:
            validate_id(project_id, "projectId")
        try:
            recall_limit = min(50, (max(25, limit * 2) if (exclude_chinese or min_duration_sec) else limit)
                               + min(20, len(excluded)))
            raw = self._run(f"ytsearch{recall_limit}:{query.strip()}", [
                "--yes-playlist", "--simulate", "--flat-playlist",
                "--print", "%(.{id,title,duration,thumbnail,channel,uploader,description,tags})j",
            ], cancel_event, timeout=timeout)
            candidates, seen, filtered, chinese_ids, short_ids = [], set(), [], [], []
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
                if identifier in excluded:
                    filtered.append(identifier)
                    continue
                if exclude_chinese and chinese_metadata(entry):
                    chinese_ids.append(identifier)
                    continue
                if short_candidate(entry, min_duration_sec):
                    short_ids.append(identifier)
                    continue
                if len(candidates) == limit:
                    continue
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
                if len(candidates) == limit and not excluded and not exclude_chinese and not min_duration_sec:
                    break
        except ValueError as exc:
            raise classify("") from exc
        except SidecarError as exc:
            if exc.code == "INGEST_LOGIN_REQUIRED":
                raise classify("unavailable") from exc
            raise
        result = {"candidates": candidates}
        if excluded:
            result.update(excludedCount=len(filtered), excludedIds=filtered)
        chinese_summary = chinese_filter_summary(len(chinese_ids))
        if min_duration_sec:
            chinese_summary["notes"].extend(min_duration_summary(len(short_ids), min_duration_sec)["notes"])
        result.update(chinese_summary, excludedShortCount=len(short_ids) if min_duration_sec else 0)
        if report_ids:
            result["excludedChineseIds"] = chinese_ids
            result["excludedShortIds"] = short_ids
        return result

    def download(self, url, dest, progress_cb=None, cancel_event=None, *, rights,
                 known_fingerprints=(), known_source_ids=(), resume_identity=None,
                 known_raw_fingerprints=(), quality="best"):
        from threading import Event

        quality = normalize_quality(quality)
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
        for item in checkpoint.iterdir():
            info = item.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1,
                    "Unsafe acquisition checkpoint contents", "PATH_FORBIDDEN")
        fd = os.open(checkpoint / "active", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "rb") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                require(False, "Acquisition already running for destination", "INVALID_TRANSITION")
            require((checkpoint / "active").exists()
                    and os.fstat(lock.fileno()).st_ino == (checkpoint / "active").lstat().st_ino
                    and not dest.exists(), "Acquisition checkpoint has been replaced", "INVALID_TRANSITION")
            try:
                result = self._download(url, dest, checkpoint, progress_cb, cancel_event,
                                        known_fingerprints, resume_identity, known_raw_fingerprints, quality)
            except SidecarError as exc:
                if (exc.code not in ("CANCELLED", "INGEST_NETWORK", "INGEST_RATE_LIMITED")
                        or not (isinstance(resume_identity, dict) and resume_identity.get("rangeSupported") is True
                                and resume_identity.get("validator"))):
                    shutil.rmtree(checkpoint, ignore_errors=True)
                raise
            except OSError as exc:
                shutil.rmtree(checkpoint, ignore_errors=True)
                if exc.errno == errno.ENOSPC:
                    raise SidecarError("DISK_FULL", "Insufficient space for media") from exc
                raise
            shutil.rmtree(checkpoint, ignore_errors=True)
            return result

    def _download(self, url, dest, checkpoint, progress, cancel, known, resume_identity, known_raw, quality):
        marker, staged = checkpoint / "identity", checkpoint / "video"
        direct = "[acodec=none][protocol=https]"
        best = f"bestvideo{direct}"
        if self.max_bytes is not None:
            selector = ["-f", f"worstvideo{direct}"]
        else:
            height = QUALITY_HEIGHT.get(quality)
            selector = ["-f", f"{best}[height<={height}]/{best}" if height else best,
                        "--format-sort-force", "-S", "height"]
        size_options = ["--max-filesize", str(self.file_limit)]
        for attempt in range(self.attempts):
            try:
                check_cancel(cancel)
                info = self._metadata(self._run(url, [*selector, "--simulate", "--dump-single-json"], cancel))
                require(isinstance(info.get("url"), str) and info["url"].startswith("https://")
                        and isinstance(info.get("format_id"), str) and info.get("acodec") == "none",
                        "Video-only direct format unavailable", "INGEST_UNAVAILABLE")
                size = info.get("filesize")
                if self.max_bytes is not None:
                    require(type(size) is int and 0 < size <= self.max_bytes,
                            "A known video-only size within the smoke-test limit is required",
                            "INGEST_SIZE_LIMIT")
                require(type(size) is not int or size <= self.file_limit,
                        "Video exceeds the acquisition size limit", "INGEST_SIZE_LIMIT")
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
                identity = [url, info["url"], info["format_id"], info.get("filesize"), expected]
                if not verified or recorded.get("identity") != identity:
                    for item in checkpoint.glob("video*"):
                        item.unlink()
                self._check_checkpoint_size(checkpoint)
                marker.write_text(json.dumps({"identity": identity, "validator": actual or (
                    recorded_validator if recorded.get("identity") == identity else None
                )}))
                require(re.fullmatch(r"[A-Za-z0-9_.-]+", info["format_id"]), "Invalid video format")

                def on_line(line):
                    self._check_checkpoint_size(checkpoint)
                    match = re.fullmatch(r"transfer:\s*([\d.]+)%", line)
                    if progress and match:
                        progress("download", min(99, float(match[1])), "Receiving picture stream")

                if not staged.exists():
                    self._run(url, [
                        "-f", info["format_id"] + direct,
                        *size_options, "-c", "--newline", "--progress",
                        "--progress-template", "download:transfer:%(progress._percent_str)s",
                        "-o", str(staged).replace("%", "%%"),
                    ], cancel, on_line)
                self._check_checkpoint_size(checkpoint)
                media = self.media.validate_video(staged, cancel)
                require(not media["hasAudio"], "Retrieved file contains an audio stream", "INVALID_MEDIA")
                # Strip container metadata and any ancillary tracks before publication.
                with staging_directory(self.media.config.work_dir, checkpoint) as work:
                    cleaned = Path(work) / "picture.mkv"
                    self.media.ffmpeg([
                        *self.media.local_input(staged), "-map", f"0:{media['videoStreamIndex']}",
                        "-c:v", "copy", "-fflags", "+bitexact", "-map_metadata", "-1",
                        "-map_chapters", "-1", str(cleaned),
                    ], cancel_event=cancel)
                    require(cleaned.stat().st_size <= self.file_limit,
                            "Video exceeds the acquisition size limit", "INGEST_SIZE_LIMIT")
                    raw_digest = fingerprint(staged, cancel)
                    digest = fingerprint(cleaned, cancel)
                    require(digest not in known and raw_digest not in known_raw,
                            "Duplicate media fingerprint", "DUPLICATE_ASSET")
                    media = self.media.validate_video(cleaned, cancel)
                    check_cancel(cancel)
                    publish_file(cleaned, dest)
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
                raise

    def import_local(self, path, dest, *, rights, known_fingerprints=(), cancel_event=None):
        validate_rights(rights)
        path = local_file(path)
        media = self.media.validate_video(path, cancel_event)
        dest = Path(dest).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        with staging_directory(self.media.config.work_dir, dest.parent) as work:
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
