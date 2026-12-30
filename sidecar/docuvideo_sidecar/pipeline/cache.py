"""Bounded local reuse of serialized inference results."""
import fcntl
import json
import logging
import math
import os
import re
import stat
import time
from collections import OrderedDict
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from threading import Lock

from ..runner import check_cancel


class ByteCache:
    def __init__(self, max_bytes, max_entries=64):
        self.max_bytes = max_bytes
        self.max_entries = max_entries
        self._entries = OrderedDict()
        self._size = 0
        self._lock = Lock()

    def get(self, key):
        with self._lock:
            value = self._entries.get(key)
            if value is not None:
                self._entries.move_to_end(key)
            return value

    def put(self, key, value, cancel_event):
        check_cancel(cancel_event)
        if len(value) > self.max_bytes:
            return
        with self._lock:
            self._size -= len(self._entries.pop(key, b""))
            self._entries[key] = value
            self._size += len(value)
            while self._size > self.max_bytes or len(self._entries) > self.max_entries:
                _, evicted = self._entries.popitem(last=False)
                self._size -= len(evicted)


def file_revision(path):
    info = path.stat()
    return str(path.resolve()), info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def runtime_revision(interpreter, package):
    path = Path(interpreter).absolute()
    # A venv entry point survives in-place runtime upgrades. Fingerprint the
    # package metadata as well as the executable for supported runtime venvs.
    metadata = path.parent.parent.glob(f"lib/python*/site-packages/{package}-*.dist-info/METADATA")
    return file_revision(path), tuple(file_revision(file) for file in sorted(metadata))


LOG = logging.getLogger(__name__)
# Bump on an incompatible format or inference/decoding/alignment change.
DISK_VERSION = b"docuvideo-inference-v1\n"
ENTRY = re.compile(r"[0-9a-f]{64}\.entry")
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


class DiskCache:
    """Share one byte budget across namespaces and cooperating processes."""

    def __init__(self, config, namespace):
        self.work_dir = config.work_dir
        self.namespace = namespace
        self.max_bytes = max(0, config.cache_max_mib) * 1024**2
        days = config.cache_retention_days
        self.retention = max(0, days) * 86400 if math.isfinite(days) else 7 * 86400
        self.max_entries = 2048

    @contextmanager
    def _locked(self):
        self.work_dir.mkdir(parents=True, exist_ok=True)
        parent = os.open(self.work_dir, DIRECTORY_FLAGS)
        try:
            for part in ("cache", "inference"):
                try:
                    os.mkdir(part, mode=0o700, dir_fd=parent)
                except FileExistsError:
                    pass
                child = os.open(part, DIRECTORY_FLAGS, dir_fd=parent)
                os.close(parent)
                parent = child
            fcntl.flock(parent, fcntl.LOCK_EX)
            yield parent
        finally:
            os.close(parent)

    def _name(self, key):
        encoded = json.dumps([self.namespace, key], ensure_ascii=True, separators=(",", ":"),
                             sort_keys=True).encode()
        return sha256(DISK_VERSION + encoded).hexdigest() + ".entry"

    def get(self, key):
        if not self.max_bytes or not self.retention:
            return None
        name = self._name(key)
        try:
            with self._locked() as directory:
                try:
                    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
                except FileNotFoundError:
                    return None
                with os.fdopen(fd, "rb") as stream:
                    info = os.fstat(fd)
                    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                        return None
                    if info.st_size <= self.max_bytes and time.time() - info.st_mtime < self.retention:
                        version = stream.read(len(DISK_VERSION))
                        checksum = stream.read(32)
                        value = stream.read(max(0, info.st_size - len(DISK_VERSION) - 32))
                        if version == DISK_VERSION and checksum == sha256(value).digest():
                            os.utime(fd)
                            LOG.info("Inference disk cache hit: %s", self.namespace)
                            return value
                os.unlink(name, dir_fd=directory)
        except OSError as exc:
            LOG.debug("Inference disk cache read unavailable: %s", exc)
        return None

    def put(self, key, value, cancel_event):
        check_cancel(cancel_event)
        if not self.retention or len(value) + len(DISK_VERSION) + 32 > self.max_bytes:
            return
        name = self._name(key)
        temporary = ".publish.tmp"
        try:
            with self._locked() as directory:
                check_cancel(cancel_event)
                # Only a crashed writer can leave this staging file behind
                # while another process holds the directory lock.
                try:
                    os.unlink(temporary, dir_fd=directory)
                except FileNotFoundError:
                    pass
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o600, dir_fd=directory)
                try:
                    with os.fdopen(fd, "wb") as stream:
                        stream.write(DISK_VERSION)
                        stream.write(sha256(value).digest())
                        stream.write(value)
                        stream.flush()
                        os.fsync(stream.fileno())
                    check_cancel(cancel_event)
                    os.replace(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)
                    self._prune(directory)
                finally:
                    try:
                        os.unlink(temporary, dir_fd=directory)
                    except FileNotFoundError:
                        pass
        except OSError as exc:
            LOG.debug("Inference disk cache write unavailable: %s", exc)

    def _prune(self, directory):
        entries = []
        total = 0
        removed = 0
        cutoff = time.time() - self.retention
        for name in os.listdir(directory):
            if not ENTRY.fullmatch(name):
                continue
            info = os.stat(name, dir_fd=directory, follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                continue
            entries.append((info.st_mtime_ns, name, info.st_size))
            total += info.st_size
        for modified, name, size in sorted(entries):
            if (modified >= cutoff * 1e9 and total <= self.max_bytes
                    and len(entries) - removed <= self.max_entries):
                break
            os.unlink(name, dir_fd=directory)
            total -= size
            removed += 1
        return {"entries": len(entries) - removed, "bytes": total, "removed": removed}

    def cleanup(self):
        try:
            with self._locked() as directory:
                return self._prune(directory)
        except OSError as exc:
            LOG.debug("Inference disk cache cleanup unavailable: %s", exc)
            return None
