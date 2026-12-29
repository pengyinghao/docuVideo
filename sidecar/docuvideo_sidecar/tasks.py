import logging
from collections import OrderedDict, deque
from threading import Condition, Event, Thread
from uuid import uuid4

from .contracts import validate_id
from .errors import SidecarError, require
from .runner import check_cancel

TERMINAL = frozenset(("completed", "failed", "cancelled"))
LOG = logging.getLogger(__name__)


class Task:
    def __init__(self, identifier, kind, publish, max_events):
        self.id = identifier
        self.kind = kind
        self.publish = publish
        self.condition = Condition()
        self.cancel_event = Event()
        self.events = deque(maxlen=max_events)
        self.seq = 0

    def next_seq(self):
        with self.condition:
            self.seq += 1
            return self.seq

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
            event = {"taskId": self.id, "seq": self.next_seq(), "status": status,
                     "stage": stage, "progress": progress,
                     "message": message, **fields}
            self.events.append(event)
            if self.publish:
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
                    lambda: cursor < self.events[-1]["seq"] or self.events[-1]["status"] in TERMINAL,
                )
                pending = [event for event in self.events if event["seq"] > cursor]
            if not pending:
                return
            yield from pending
            cursor = pending[-1]["seq"]
            if pending[-1]["status"] in TERMINAL:
                return


class TaskManager:
    def __init__(self, operations, callback=None, publish_result=None, *, bind_payload=None,
                 max_pending=64, max_completed=200, max_events=2000):
        require(max_pending >= 0 and max_completed > 0 and max_events > 0,
                "Invalid task limits")
        self.operations = operations
        self.callback = callback
        self.publish_result = publish_result
        self.bind_payload = bind_payload
        self.tasks = {}
        self.completed = OrderedDict()
        self.pending = {}
        self.running = False
        self.max_pending = max_pending
        self.max_completed = max_completed
        self.max_events = max_events
        self.condition = Condition()
        self.closed = False
        self.worker = Thread(target=self._run, name="pipeline", daemon=True)
        self.worker.start()

    def submit(self, kind, payload, identifier=None):
        require(isinstance(kind, str) and kind in self.operations,
                "Task kind is unavailable", "NOT_IMPLEMENTED")
        require(isinstance(payload, dict), "payload must be an object")
        identifier = identifier if identifier is not None else uuid4().hex
        validate_id(identifier, "taskId")

        with self.condition:
            require(not self.closed, "Sidecar is shutting down", "INVALID_TRANSITION")
            require(identifier not in self.tasks, "taskId already exists", "INVALID_TRANSITION")
            capacity = self.max_pending + (not self.running)
            require(len(self.pending) < capacity, "Task queue is full", "QUEUE_FULL")
            task = Task(identifier, kind, self.callback, self.max_events)
            task.emit("queued", kind, 0, "Task queued")
            self.tasks[identifier] = task
            self.pending[identifier] = payload
            self.condition.notify()
            return task

    def _retain_terminal(self, identifier):
        self.completed[identifier] = None
        if len(self.completed) > self.max_completed:
            evicted, _ = self.completed.popitem(last=False)
            del self.tasks[evicted]

    def _run(self):
        while True:
            with self.condition:
                self.condition.wait_for(lambda: self.pending or self.closed)
                if not self.pending:
                    return
                identifier = next(iter(self.pending))
                payload = self.pending.pop(identifier)
                task = self.tasks[identifier]
                self.running = True
                task.emit("running", task.kind, 0, "Task started")
            try:
                self._execute(task, payload)
            finally:
                with self.condition:
                    self.running = False
                    self._retain_terminal(identifier)

    def cancel(self, identifier):
        with self.condition:
            task = self.get(identifier)
            snapshot = task.cancel()
            if identifier in self.pending:
                del self.pending[identifier]
                self._retain_terminal(identifier)
            return snapshot

    def _execute(self, task, payload):
        def progress(stage, value, message):
            check_cancel(task.cancel_event)
            task.emit("running", stage, max(0, min(99, value)), message)

        try:
            check_cancel(task.cancel_event)
            if self.bind_payload:
                payload = self.bind_payload(payload)
            result = self.operations[task.kind](payload, progress, task.cancel_event)
            if self.publish_result:
                self.publish_result(task, payload, result)
        except SidecarError as exc:
            error = exc
        except MemoryError:
            error = SidecarError("MEMORY_INSUFFICIENT", "Insufficient local memory")
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            error = SidecarError("BAD_REQUEST", "Invalid task payload", {"type": type(exc).__name__})
        except OSError as exc:
            import errno

            code = "DISK_FULL" if exc.errno == errno.ENOSPC else "IO_ERROR"
            error = SidecarError(code, "Local media I/O failed")
        except Exception:
            LOG.exception("Pipeline task failed unexpectedly")
            error = SidecarError("INTERNAL", "Unexpected sidecar failure")
        else:
            # Returning means the operation has already passed its publication boundary.
            task.emit("completed", task.kind, 100, "Task completed", result=result)
            return

        status = "cancelled" if error.code == "CANCELLED" else "failed"
        if status == "failed" and error.code != "CALLBACK_FAILED" and self.publish_result:
            self.publish_result(task, payload, error=error.as_dict())
        task.emit(status, task.kind, 0, str(error), error=error.as_dict())

    def get(self, identifier):
        with self.condition:
            task = self.tasks.get(identifier)
            if identifier in self.completed:
                self.completed.move_to_end(identifier)
        require(task is not None, "Task not found", "NOT_FOUND")
        return task

    def close(self):
        with self.condition:
            self.closed = True
            for identifier, task in self.tasks.items():
                if identifier not in self.completed:
                    task.cancel_event.set()
            self.condition.notify_all()
        self.worker.join()
