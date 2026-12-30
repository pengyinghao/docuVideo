import os
from pathlib import Path
import subprocess
import sys
from time import monotonic, sleep

import pytest

from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.lifecycle import clean_task_scratch, task_scratch
from docuvideo_sidecar.runner import ProcessRunner, child_environment


def test_progress_watchdog_reaps_process_group(tmp_path, monkeypatch):
    monkeypatch.setenv("DOCUVIDEO_PROCESS_STALL_SECONDS", ".35")
    late = tmp_path / "descendant-survived"
    descendant = f"import time; from pathlib import Path; time.sleep(.85); Path({str(late)!r}).touch()"
    script = ("import subprocess, sys, time; "
              f"subprocess.Popen([sys.executable, '-c', {descendant!r}]); "
              "print('out_time_us=1', flush=True); time.sleep(20)")
    start = monotonic()
    lines = []
    with pytest.raises(SidecarError) as error:
        ProcessRunner()([sys.executable, "-c", script], on_line=lines.append, timeout=10)
    assert error.value.code == "PROCESS_STALLED"
    assert lines == ["out_time_us=1"] and monotonic() - start < 2
    sleep(.85)
    assert not late.exists()


def test_progress_renews_watchdog_and_total_timeout_still_applies(monkeypatch):
    monkeypatch.setenv("DOCUVIDEO_PROCESS_STALL_SECONDS", ".5")
    command = [sys.executable, "-u", "-c", "import time\nfor i in range(10):\n print(i); time.sleep(.09)"]
    lines = []
    ProcessRunner()(command, on_line=lines.append, timeout=4)
    assert lines == list(map(str, range(10)))
    with pytest.raises(SidecarError) as error:
        ProcessRunner()(command, on_line=lines.append, timeout=.3)
    assert error.value.code == "PROCESS_TIMEOUT"


def test_child_environment_removes_secret_from_inherited_and_explicit_env(monkeypatch):
    monkeypatch.setenv("DOCUVIDEO_CLOUD_API_KEY", "test-secret")
    command = [sys.executable, "-c", "import os; print(os.environ.get('DOCUVIDEO_CLOUD_API_KEY'))"]
    assert ProcessRunner()(command).strip() == b"None"
    assert ProcessRunner()(command, env=dict(os.environ)).strip() == b"None"
    assert child_environment({"DOCUVIDEO_CLOUD_API_KEY": "test-secret", "HF_HUB_OFFLINE": "1"}) == {
        "HF_HUB_OFFLINE": "1"
    }


def test_scratch_sweeper_preserves_active_recent_and_symlinks(tmp_path):
    root = tmp_path / "tmp"
    root.mkdir()
    old = root / "task-orphan"
    old.mkdir()
    fresh = root / "task-fresh"
    fresh.mkdir()
    evidence = root / "optimize"
    evidence.mkdir()
    sentinel = evidence / "report"
    sentinel.touch()
    (old / "escape").symlink_to(evidence, target_is_directory=True)
    (root / "task-link").symlink_to(evidence, target_is_directory=True)
    os.utime(old, (1, 1))
    with pytest.raises(RuntimeError), task_scratch(tmp_path) as directory:
        active = Path(directory)
        os.utime(active, (1, 1))
        clean_task_scratch(tmp_path, 24)
        assert active.is_dir() and fresh.is_dir() and sentinel.is_file()
        assert not old.exists()
        assert (root / "task-link").is_symlink()
        raise RuntimeError("exercise failure cleanup")
    assert not active.exists()


@pytest.mark.parametrize("disabled", [False, True])
def test_service_exits_after_its_parent_leaves(tmp_path, disabled):
    state = tmp_path / "state"
    supervisor = """
import os, subprocess, sys
from pathlib import Path
from time import monotonic, sleep

state = Path(sys.argv[1])
code = '''
import os, sys
from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from docuvideo_sidecar.lifecycle import service_lifetime
state = Path(sys.argv[1])
with HTTPServer(('127.0.0.1', 0), BaseHTTPRequestHandler) as server:
    with service_lifetime(server, parent_pid=os.getppid(), poll_seconds=.05):
        state.write_text(str(server.server_port))
        server.serve_forever(poll_interval=.05)
state.with_suffix('.stopped').touch()
'''
child = subprocess.Popen([sys.executable, '-B', '-c', code, str(state)],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
deadline = monotonic() + 3
while not state.exists() and monotonic() < deadline and child.poll() is None:
    sleep(.02)
print(child.pid, flush=True)
"""
    env = child_environment() | {"DOCUVIDEO_EXIT_ON_PARENT_EXIT": "0" if disabled else "1"}
    pid = int(subprocess.check_output([sys.executable, "-B", "-c", supervisor, str(state)], env=env, timeout=5))
    try:
        assert state.is_file()
        stopped = state.with_suffix(".stopped")
        deadline = monotonic() + (.35 if disabled else 3)
        while not stopped.exists() and monotonic() < deadline:
            sleep(.05)
        assert stopped.exists() is not disabled
    finally:
        if not state.with_suffix(".stopped").exists():
            os.kill(pid, 15)


def test_ffmpeg_repeated_heartbeat_is_not_forward_progress(monkeypatch):
    monkeypatch.setenv("DOCUVIDEO_PROCESS_STALL_SECONDS", ".35")
    script = "import time\nwhile True:\n print('out_time_us=100'); print('progress=continue'); time.sleep(.07)"
    lines = []
    with pytest.raises(SidecarError) as error:
        ProcessRunner()([sys.executable, "-u", "-c", script, "-progress", "pipe:1"],
                        on_line=lines.append, timeout=4)
    assert error.value.code == "PROCESS_STALLED"
    assert lines.count("progress=continue") >= 2
