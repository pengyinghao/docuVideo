import logging
from concurrent.futures import ThreadPoolExecutor
from threading import Condition, Event, Lock
from uuid import uuid4

from .errors import SidecarError, require
from .runner import check_cancel

TERMINAL = frozenset(("completed", "failed", "cancelled"))
LOG = logging.getLogger(__name__)


class Task:
    def __init__(self, identifier, kind, publish):
        self.id = identifier
        self.kind = kind
        self.publish = publish
        self.condition = Condition()
        self.cancel_event = Event()
        self.events = []

    def emit(self, status, stage, progress, message, **fields):
        with self.condition:
            if self.events and self.events[-1]["status"] in TERMINAL:
                return
            last_progress = self.events[-1]["progress"] if self.events else 0
            progress = max(last_progress, round(progress))
            if status == "running" and self.events:
                previous = self.events[-1]
                if (status, stage, progress, message) == (
                    previous["status"], previous["stage"], previous["progress"], previous["message"],
                ):
                    return
            event = {"taskId": self.id, "seq": len(self.events) + 1, "status": status,
                     "stage": stage, "progress": progress,
                     "message": message, **fields}
            self.events.append(event)
            self.publish(event)
            self.condition.notify_all()

    def snapshot(self):
        with self.condition:
            return dict(self.events[-1], kind=self.kind, cancelRequested=self.cancel_event.is_set())

    def cancel(self):
        with self.condition:
            status = self.events[-1]["status"]
            require(status not in TERMINAL, "Task is already terminal", "INVALID_TRANSITION")
            self.cancel_event.set()
            if status == "queued":
                self.emit("cancelled", self.kind, 0, "Task cancelled",
                          error=SidecarError("CANCELLED", "Task cancelled").as_dict())
            return self.snapshot()

    def stream(self, after_seq):
        cursor = after_seq
        while True:
            with self.condition:
                self.condition.wait_for(
                    lambda: cursor < len(self.events) or self.events[-1]["status"] in TERMINAL,
                )
                pending = self.events[cursor:]
            if not pending:
                return
            yield from pending
            cursor += len(pending)
            if pending[-1]["status"] in TERMINAL:
                return


class TaskManager:
    def __init__(self, operations, callback=None):
        self.operations = operations
        self.callback = callback
        self.tasks = {}
        self.lock = Lock()
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pipeline")
        self.outbound = ThreadPoolExecutor(max_workers=1, thread_name_prefix="callback")
        self.closed = False

    def submit(self, kind, payload, identifier=None):
        require(isinstance(kind, str) and kind in self.operations,
                "Task kind is unavailable", "NOT_IMPLEMENTED")
        require(isinstance(payload, dict), "payload must be an object")
        identifier = identifier if identifier is not None else uuid4().hex
        require(isinstance(identifier, str) and 0 < len(identifier) <= 128
                and identifier.isascii() and all(c.isalnum() or c in "-_" for c in identifier),
                "Invalid taskId")

        def publish(event):
            if self.callback:
                self.outbound.submit(self.callback, event, kind, payload)

        with self.lock:
            require(not self.closed, "Sidecar is shutting down", "INVALID_TRANSITION")
            require(identifier not in self.tasks, "taskId already exists", "INVALID_TRANSITION")
            task = Task(identifier, kind, publish)
            task.emit("queued", kind, 0, "Task queued")
            self.tasks[identifier] = task
            self.worker.submit(self._execute, task, payload)
            return task

    def _execute(self, task, payload):
        def progress(stage, value, message):
            check_cancel(task.cancel_event)
            task.emit("running", stage, max(0, min(99, value)), message)

        try:
            progress(task.kind, 0, "Task started")
            result = self.operations[task.kind](payload, progress, task.cancel_event)
        except SidecarError as exc:
            status = "cancelled" if exc.code == "CANCELLED" else "failed"
            task.emit(status, task.kind, 0, str(exc), error=exc.as_dict())
        except MemoryError:
            error = SidecarError("MEMORY_INSUFFICIENT", "Insufficient local memory")
            task.emit("failed", task.kind, 0, str(error), error=error.as_dict())
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            error = SidecarError("BAD_REQUEST", "Invalid task payload", {"type": type(exc).__name__})
            task.emit("failed", task.kind, 0, str(error), error=error.as_dict())
        except OSError as exc:
            import errno

            code = "DISK_FULL" if exc.errno == errno.ENOSPC else "IO_ERROR"
            error = SidecarError(code, "Local media I/O failed")
            task.emit("failed", task.kind, 0, str(error), error=error.as_dict())
        except Exception:
            LOG.exception("Pipeline task failed unexpectedly")
            error = SidecarError("INTERNAL", "Unexpected sidecar failure")
            task.emit("failed", task.kind, 0, str(error), error=error.as_dict())
        else:
            # Returning means the operation has already passed its publication boundary.
            task.emit("completed", task.kind, 100, "Task completed", result=result)

    def get(self, identifier):
        with self.lock:
            task = self.tasks.get(identifier)
        require(task is not None, "Task not found", "NOT_FOUND")
        return task

    def close(self):
        with self.lock:
            self.closed = True
            for task in self.tasks.values():
                task.cancel_event.set()
        self.worker.shutdown(wait=True)
        self.outbound.shutdown(wait=True)
