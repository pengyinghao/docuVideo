"""Bounded local reuse of serialized inference results."""
from collections import OrderedDict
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
