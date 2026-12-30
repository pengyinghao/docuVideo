"""Run independent analysis units with bounded, cancellable concurrency."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import os
from threading import Event, Lock

from ..errors import require
from ..runner import check_cancel


def concurrency(name, default):
    value = os.environ.get(name, str(default))
    require(value in ("1", "2"), f"{name} must be 1 or 2")
    return int(value)


def representatives(items, limit):
    if len(items) <= limit:
        return items
    return [items[round(i * (len(items) - 1) / (limit - 1))] for i in range(limit)]


class AnalysisCancellation:
    def __init__(self, caller):
        self.caller = caller
        self.stopped = Event()

    def is_set(self):
        return self.stopped.is_set() or (self.caller is not None and self.caller.is_set())


def ordered_analysis(items, workers, analyze, *, cancel_event, report=None):
    """Report progress by completed work and return results in input order."""
    fractions = [0.0] * len(items)
    lock = Lock()
    cancel = AnalysisCancellation(cancel_event)

    def run(index, item):
        def advance(fraction, message):
            check_cancel(cancel)
            if report:
                with lock:
                    fractions[index] = fraction
                    report(sum(fractions) / len(items), message)

        check_cancel(cancel)
        return analyze(item, cancel, advance)

    if workers == 1 or len(items) < 2:
        return [run(index, item) for index, item in enumerate(items)]

    results = [None] * len(items)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(run, index, item): index for index, item in enumerate(items)}
        try:
            for future in as_completed(futures):
                check_cancel(cancel)
                results[futures[future]] = future.result()
        except BaseException:
            cancel.stopped.set()
            for future in futures:
                future.cancel()
            raise
    return results
