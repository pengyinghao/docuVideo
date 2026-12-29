import os
import queue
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


class ProcessRunner:
    """Drain both subprocess pipes and terminate the entire process group on interruption."""

    def __call__(self, argv, *, cancel_event=None, on_line=None, cwd=None,
                 missing_code="FFMPEG_NOT_FOUND", timeout=3600, env=None):
        check_cancel(cancel_event)
        child_env = os.environ if env is None else env
        if "DOCUVIDEO_CLOUD_API_KEY" in child_env:
            env = dict(child_env)
            env.pop("DOCUVIDEO_CLOUD_API_KEY")
        try:
            child = subprocess.Popen(
                argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, cwd=cwd, env=env, start_new_session=True,
            )
        except FileNotFoundError as exc:
            raise SidecarError(missing_code, f"Executable unavailable: {argv[0]}") from exc

        messages = queue.Queue(maxsize=128)
        stderr = bytearray()

        def read_stdout():
            with child.stdout:
                if on_line is None:
                    while data := child.stdout.read(65536):
                        messages.put(data)
                else:
                    for line in child.stdout:
                        messages.put(line)
            messages.put(None)

        def read_stderr():
            with child.stderr:
                while data := child.stderr.read(8192):
                    stderr.extend(data)
                    del stderr[:-32768]

        stdout_reader = threading.Thread(target=read_stdout, daemon=True)
        stderr_reader = threading.Thread(target=read_stderr, daemon=True)
        stdout_reader.start()
        stderr_reader.start()
        output = bytearray()
        deadline = time.monotonic() + timeout
        try:
            while True:
                check_cancel(cancel_event)
                if time.monotonic() >= deadline:
                    raise SidecarError("PROCESS_TIMEOUT", "Media command timed out")
                try:
                    data = messages.get(timeout=0.1)
                except queue.Empty:
                    continue
                if data is None:
                    break
                if on_line is None:
                    output.extend(data)
                else:
                    on_line(data.decode("utf-8", errors="replace").strip())
            while child.poll() is None or stderr_reader.is_alive():
                check_cancel(cancel_event)
                if time.monotonic() >= deadline:
                    raise SidecarError("PROCESS_TIMEOUT", "Media command timed out")
                stderr_reader.join(0.05)
                if not stderr_reader.is_alive():
                    time.sleep(0.02)
        except BaseException:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except PermissionError:
                # macOS can report EPERM when the process group exits during cancellation.
                if child.poll() is None:
                    child.kill()
            child.wait()
            while stdout_reader.is_alive():
                try:
                    messages.get(timeout=0.05)
                except queue.Empty:
                    pass
            stderr_reader.join()
            raise

        if child.returncode:
            raise CommandFailed(stderr.decode("utf-8", errors="replace"))
        return bytes(output)
