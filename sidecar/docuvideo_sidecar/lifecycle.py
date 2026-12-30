"""Process lifetime and private scratch directories for the local services."""
import errno
import os
import shutil
import signal
import stat
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from threading import Event, Thread

import fcntl

from .model_worker import close_model_workers
from .runner import drain_processes, shutdown_requested


@contextmanager
def service_lifetime(server, *, parent_pid, poll_seconds=5):
    done = Event()

    def stop():
        shutdown_requested.set()
        server.shutdown()

    def watch_parent():
        while not done.wait(poll_seconds):
            if os.getppid() != parent_pid or parent_pid == 1:
                stop()
                return

    old_handler = signal.signal(signal.SIGTERM, lambda *_: Thread(target=stop, daemon=True).start())
    watcher = None
    if os.environ.get("DOCUVIDEO_EXIT_ON_PARENT_EXIT", "1") != "0":
        watcher = Thread(target=watch_parent, daemon=True)
        watcher.start()
    try:
        yield
    finally:
        done.set()
        shutdown_requested.set()
        if watcher:
            watcher.join()
        close_model_workers()
        drain_processes()
        signal.signal(signal.SIGTERM, old_handler)


@contextmanager
def _scratch_namespace(work_dir):
    root = Path(work_dir).resolve() / "tmp"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        lock = os.open(".lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield root, fd
        finally:
            os.close(lock)
    finally:
        os.close(fd)


@contextmanager
def task_scratch(work_dir):
    with _scratch_namespace(work_dir) as (root, _):
        directory = tempfile.TemporaryDirectory(dir=root, prefix="task-")
        try:
            lease = (Path(directory.name) / ".active").open("xb")
            fcntl.flock(lease, fcntl.LOCK_EX)
        except BaseException:
            directory.cleanup()
            raise
    with lease, directory as path:
        yield path


@contextmanager
def staging_directory(work_dir, destination_parent):
    """Keep staging on the output volume for atomic publication."""
    destination_parent = Path(destination_parent)
    Path(work_dir).mkdir(parents=True, exist_ok=True)
    if Path(work_dir).stat().st_dev == destination_parent.stat().st_dev:
        with task_scratch(work_dir) as path:
            yield path
    else:
        with tempfile.TemporaryDirectory(dir=destination_parent, prefix="task-") as path:
            yield path


def clean_task_scratch(work_dir, retention_hours):
    cutoff = time.time() - max(0, retention_hours) * 3600
    with _scratch_namespace(work_dir) as (_, fd):
        for name in os.listdir(fd):
            if not name.startswith("task-"):
                continue
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if not stat.S_ISDIR(info.st_mode) or info.st_mtime > cutoff:
                    continue
                task_fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                try:
                    lease = os.open(".active", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW,
                                    0o600, dir_fd=task_fd)
                    try:
                        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        if shutil.rmtree.avoids_symlink_attacks:
                            shutil.rmtree(name, dir_fd=fd)
                    finally:
                        os.close(lease)
                finally:
                    os.close(task_fd)
            except (FileNotFoundError, BlockingIOError, PermissionError, NotADirectoryError):
                continue
            except OSError as exc:
                if exc.errno != errno.ELOOP:
                    raise
