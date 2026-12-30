"""One serial, lazily loaded native model process per inference backend."""
import atexit
from collections import deque
import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from contextlib import redirect_stdout

from .errors import SidecarError
from .runner import CommandFailed, check_cancel, child_environment, shutdown_requested


class ModelWorker:
    def __init__(self, idle_seconds=300):
        self.idle_seconds = idle_seconds
        self._lock = threading.Lock()
        self._child = None
        self._timer = None
        self._revision = None

    def _stop(self):
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        child, self._child = self._child, None
        if child is not None:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except PermissionError:
                if child.poll() is None:
                    child.kill()
            child.wait()
            child.stdin.close()

    def close(self):
        with self._lock:
            self._stop()

    def _expire(self):
        with self._lock:
            if self._timer is threading.current_thread():
                self._stop()

    def _start(self, command, revision, env, cwd):
        self._stop()
        self._child = subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=child_environment(env), cwd=cwd, start_new_session=True,
        )
        self._revision = revision
        self._responses = queue.Queue()
        self._stderr = deque(maxlen=8)

        def read_replies(stream, responses):
            with stream:
                for line in stream:
                    responses.put(line)
            responses.put(None)

        def read_errors(stream, errors):
            with stream:
                while chunk := stream.read1(4096):
                    errors.append(chunk)

        threading.Thread(target=read_replies, args=(self._child.stdout, self._responses),
                         daemon=True).start()
        threading.Thread(target=read_errors, args=(self._child.stderr, self._stderr),
                         daemon=True).start()

    @staticmethod
    def _send(child, message):
        child.stdin.write(json.dumps(message, allow_nan=False).encode() + b"\n")
        child.stdin.flush()

    def request(self, command, revision, arguments, *, timeout, cancel_event=None, env=None, cwd=None):
        while not self._lock.acquire(timeout=0.05):
            check_cancel(cancel_event)
            check_cancel(shutdown_requested)
        try:
            check_cancel(cancel_event)
            check_cancel(shutdown_requested)
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None

            deadline = time.monotonic() + timeout
            # Replay once after a transport failure. Each request owns its output
            # scratch file, and the worker has no externally visible side effects.
            for attempt in range(2):
                try:
                    identity = (tuple(command), revision, cwd)
                    if self._child is None or self._child.poll() is not None or self._revision != identity:
                        self._start(command, identity, env, cwd)
                    return self._exchange(arguments, deadline, cancel_event)
                except (BrokenPipeError, EOFError, ValueError) as exc:
                    stderr = b"".join(self._stderr.copy()).decode(errors="replace")
                    self._stop()
                    check_cancel(cancel_event)
                    check_cancel(shutdown_requested)
                    if attempt:
                        raise CommandFailed(stderr or str(exc)) from exc
                except FileNotFoundError as exc:
                    raise SidecarError("MODEL_MISSING", "Model runtime unavailable") from exc
        finally:
            if self._child is not None:
                timer = threading.Timer(self.idle_seconds, self._expire)
                timer.daemon = True
                self._timer = timer
                timer.start()
            self._lock.release()

    def _exchange(self, arguments, deadline, cancel_event):
        child = self._child
        self._send(child, arguments)
        cancel_deadline = None
        while True:
            if shutdown_requested.is_set():
                self._stop()
                check_cancel(shutdown_requested)
            if cancel_event is not None and cancel_event.is_set() and cancel_deadline is None:
                cancel_deadline = time.monotonic() + 1
                self._send(child, None)
            now = time.monotonic()
            if cancel_deadline is not None and now >= cancel_deadline:
                self._stop()
                check_cancel(cancel_event)
                raise SidecarError("CANCELLED", "Task cancelled")
            if now >= deadline:
                self._stop()
                check_cancel(cancel_event)
                raise SidecarError("PROCESS_TIMEOUT", "Model command timed out")
            try:
                line = self._responses.get(timeout=0.05)
            except queue.Empty:
                continue
            if line is None:
                raise EOFError("Model worker exited before replying")
            response = json.loads(line)
            if not isinstance(response, dict) or not {"error", "code", "result"} & response.keys():
                raise ValueError("Invalid model worker response")
            if cancel_deadline is not None:
                raise SidecarError("CANCELLED", "Task cancelled")
            check_cancel(cancel_event)
            if response.get("code") == "MODEL_MISSING":
                raise SidecarError("MODEL_MISSING", "Install the local model runtime")
            if response.get("code") == "MEMORY_INSUFFICIENT":
                self._stop()
                raise SidecarError("MEMORY_INSUFFICIENT", "Local inference memory insufficient")
            if "error" in response:
                raise CommandFailed(response["error"])
            if "result" not in response:
                raise ValueError("Invalid model worker response code")
            return response["result"]


asr_worker = ModelWorker()
kokoro_worker = ModelWorker()
piper_worker = ModelWorker()


@atexit.register
def close_model_workers():
    for worker in (asr_worker, kokoro_worker, piper_worker):
        worker.close()


def serve(load_model, run, model_path):
    """The input thread receives cancellation even during native inference."""
    requests = queue.Queue(maxsize=1)

    def read_requests():
        cancel = None
        try:
            for line in sys.stdin:
                arguments = json.loads(line)
                if arguments is None:
                    if cancel is not None:
                        cancel.set()
                else:
                    cancel = threading.Event()
                    requests.put((arguments, cancel))
        finally:
            # Closing the parent pipe must also stop an idle or busy model.
            os._exit(0)

    # Reserve stdout for the protocol, including when native libraries log to fd 1.
    with os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8") as replies:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
        threading.Thread(target=read_requests, daemon=True).start()
        with redirect_stdout(sys.stderr):
            model = None
            while True:
                arguments, cancel = requests.get()
                try:
                    if model is None:
                        model = load_model(model_path)
                    check_cancel(cancel)
                    value = run(model, *arguments, cancel_event=cancel)
                    check_cancel(cancel)
                    message = json.dumps({"result": value}, ensure_ascii=False, allow_nan=False)
                except ModuleNotFoundError:
                    message = json.dumps({"code": "MODEL_MISSING"})
                except MemoryError:
                    message = json.dumps({"code": "MEMORY_INSUFFICIENT"})
                except Exception as exc:
                    message = json.dumps({"error": f"{type(exc).__name__}: {exc}"})
                print(message, file=replies, flush=True)
