import os
import queue
import re
import signal
import subprocess
import threading
import time

from .errors import SidecarError


class CommandFailed(SidecarError):
    def __init__(self, stderr):
        self.stderr = stderr
        super().__init__("PROCESS_FAILED", "Media command failed")


def check_cancel(cancel_event):
    if cancel_event is not None and cancel_event.is_set():
        raise SidecarError("CANCELLED", "Task cancelled")


shutdown_requested = threading.Event()
_active = set()
_active_changed = threading.Condition()


def drain_processes():
    with _active_changed:
        _active_changed.wait_for(lambda: not _active, timeout=3)

def child_environment(env=None):
    return {key: value for key, value in (os.environ if env is None else env).items()
            if key.upper() != "DOCUVIDEO_CLOUD_API_KEY"}


class ProcessRunner:
    """Drain both subprocess pipes and terminate the entire process group on interruption."""

    def __call__(self, argv, *, cancel_event=None, on_line=None, cwd=None,
                 missing_code="FFMPEG_NOT_FOUND", timeout=3600, env=None, stderr_output=False,
                 max_output_bytes=None):
        check_cancel(cancel_event)
        stall_timeout = (float(os.environ.get("DOCUVIDEO_PROCESS_STALL_SECONDS", "120"))
                         if on_line is not None else 0)
        try:
            with _active_changed:
                check_cancel(shutdown_requested)
                child = subprocess.Popen(
                    argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE, cwd=cwd, env=child_environment(env), start_new_session=True,
                )
                _active.add(child)
        except FileNotFoundError as exc:
            raise SidecarError(missing_code, f"Executable unavailable: {argv[0]}") from exc
        try:
            ffmpeg_progress = on_line is not None and "-progress" in argv
            return self._collect(child, cancel_event, on_line, timeout, stall_timeout, ffmpeg_progress,
                                 stderr_output, max_output_bytes)
        finally:
            with _active_changed:
                _active.discard(child)
                _active_changed.notify_all()

    def _collect(self, child, cancel_event, on_line, timeout, stall_timeout, ffmpeg_progress, stderr_output,
                 max_output_bytes):
        messages = queue.Queue(maxsize=128)
        stderr = bytearray()

        interrupted = threading.Event()

        def enqueue(data):
            while not interrupted.is_set():
                try:
                    messages.put(data, timeout=0.05)
                    return
                except queue.Full:
                    continue

        def read_stdout():
            with child.stdout:
                if on_line is None:
                    while data := child.stdout.read(65536):
                        enqueue(data)
                else:
                    for line in child.stdout:
                        enqueue(line)
            enqueue(None)

        def read_stderr():
            with child.stderr:
                while data := child.stderr.read(8192):
                    stderr.extend(data)
                    del stderr[:-32768]

        stdout_reader = threading.Thread(target=read_stdout, daemon=True)
        stderr_reader = threading.Thread(target=read_stderr, daemon=True)
        output = bytearray()
        deadline = time.monotonic() + timeout
        last_progress = time.monotonic()
        out_time = None

        def check_interruption():
            check_cancel(cancel_event)
            check_cancel(shutdown_requested)
            now = time.monotonic()
            if now >= deadline:
                raise SidecarError("PROCESS_TIMEOUT", "Media command timed out")
            if on_line is not None and stall_timeout > 0 and now - last_progress >= stall_timeout:
                raise SidecarError("PROCESS_STALLED", "Media command stopped reporting progress")

        try:
            stdout_reader.start()
            stderr_reader.start()
            while True:
                check_interruption()
                try:
                    data = messages.get(timeout=0.1)
                except queue.Empty:
                    continue
                if data is None:
                    break
                if on_line is None:
                    if max_output_bytes is not None and len(output) + len(data) > max_output_bytes:
                        raise SidecarError("PROCESS_OUTPUT_LIMIT", "Media command output exceeded its limit")
                    output.extend(data)
                else:
                    line = data.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    if not ffmpeg_progress or line == "progress=end":
                        last_progress = time.monotonic()
                    elif match := re.fullmatch(r"out_time_us=(-?\d+)", line):
                        position = int(match[1])
                        if out_time is None or position > out_time:
                            last_progress, out_time = time.monotonic(), position
                    on_line(line)
            while child.poll() is None or stderr_reader.is_alive():
                check_interruption()
                stderr_reader.join(0.05)
                if not stderr_reader.is_alive():
                    time.sleep(0.02)
        except BaseException:
            interrupted.set()
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except PermissionError:
                # macOS can report EPERM when the process group exits during cancellation.
                if child.poll() is None:
                    child.kill()
            child.wait()
            for reader in (stdout_reader, stderr_reader):
                if reader.ident is not None:
                    reader.join(timeout=1)
            raise

        if child.returncode:
            raise CommandFailed(stderr.decode("utf-8", errors="replace"))
        return bytes(stderr if stderr_output else output)
