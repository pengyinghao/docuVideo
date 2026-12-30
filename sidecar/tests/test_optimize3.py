import os
from pathlib import Path
import sys
from threading import Barrier, Event, Thread
from time import monotonic, sleep

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.edl import from_request
from docuvideo_sidecar.media.ffmpeg import Media
from docuvideo_sidecar.model_worker import ModelWorker
from docuvideo_sidecar.pipeline.ingest import fingerprint
from docuvideo_sidecar.pipeline.segment import segment_video
from docuvideo_sidecar.pipeline.style import analyze_style


WORKER = """
import os
from pathlib import Path
from time import sleep
from docuvideo_sidecar.model_worker import serve
from docuvideo_sidecar.runner import check_cancel

def run(model, action, marker, *, cancel_event):
    path = Path(marker)
    if action == "crash" and not path.exists():
        path.touch()
        os._exit(17)
    if action in {"wait", "hang"}:
        path.touch()
        if action == "hang":
            sleep(10)
        while not cancel_event.wait(.02):
            pass
        check_cancel(cancel_event)
    return [os.getpid(), model, os.environ.get("DOCUVIDEO_CLOUD_API_KEY")]

serve(str, run, "fixture")
"""


@pytest.fixture
def worker():
    instance = ModelWorker()
    try:
        yield instance
    finally:
        instance.close()


def request(worker, tmp_path, action="ok", revision=1, cancel_event=None, timeout=5):
    return worker.request(
        [sys.executable, "-B", "-c", WORKER], revision, [action, str(tmp_path / action)],
        timeout=timeout, cancel_event=cancel_event, env=os.environ | {"DOCUVIDEO_CLOUD_API_KEY": "secret"},
    )


def wait_for(condition, seconds=5):
    deadline = monotonic() + seconds
    while not condition() and monotonic() < deadline:
        sleep(.02)
    assert condition()


def test_worker_reuses_process_and_restarts_for_model_revision_and_crash(worker, tmp_path):
    first = request(worker, tmp_path)
    assert first[1:] == ["fixture", None]
    assert request(worker, tmp_path) == first
    second = request(worker, tmp_path, revision=2)
    assert second[0] != first[0]
    third = request(worker, tmp_path, action="crash", revision=2)
    assert (tmp_path / "crash").is_file() and third[0] != second[0]
    assert request(worker, tmp_path, revision=2) == third


@pytest.mark.parametrize(("action", "reused"), [("wait", True), ("hang", False)])
def test_cancellation_and_next_request(worker, tmp_path, action, reused):
    first = request(worker, tmp_path)
    cancelled = Event()

    def interrupt():
        wait_for((tmp_path / action).exists)
        cancelled.set()

    controller = Thread(target=interrupt)
    controller.start()
    try:
        with pytest.raises(SidecarError, match="cancelled") as exc:
            request(worker, tmp_path, action=action, cancel_event=cancelled)
    finally:
        controller.join()
    assert exc.value.code == "CANCELLED"
    assert (request(worker, tmp_path) == first) is reused


def test_worker_timeout_and_idle_exit(worker, tmp_path):
    worker.idle_seconds = .15
    original = request(worker, tmp_path)
    child = worker._child
    wait_for(lambda: child.poll() is not None)
    assert request(worker, tmp_path)[0] != original[0]
    child = worker._child
    with pytest.raises(SidecarError) as exc:
        request(worker, tmp_path, action="hang", timeout=.25)
    assert exc.value.code == "PROCESS_TIMEOUT"
    assert child.poll() is not None
    assert request(worker, tmp_path)[0] != child.pid


def test_batched_jpegs_preserve_order_and_one_decode(source, tmp_path):
    media = Media(Config(work_dir=tmp_path))
    run = media.run
    commands = []

    def track(argv, **kwargs):
        commands.append(argv)
        return run(argv, **kwargs)

    media.run = track
    times = [2.5, 0, 1.125, 2.5]
    frames = media.jpegs_at(source, times)
    assert list(frames) == [2.5, 0, 1.125]
    assert len(commands) == 1
    for time, jpeg in frames.items():
        assert jpeg.startswith(b"\xff\xd8") and jpeg.endswith(b"\xff\xd9")
        assert jpeg == media.jpeg_at(source, time)


def test_batch_falls_back_when_two_times_select_the_same_frame(source, tmp_path):
    media = Media(Config(work_dir=tmp_path))
    calls = []
    single = media.jpeg_at

    def track(path, time, *args, **kwargs):
        calls.append(time)
        return single(path, time, *args, **kwargs)

    media.jpeg_at = track
    frames = media.jpegs_at(source, [.001, .002])
    assert calls == [.001, .002]
    assert frames[.001] == frames[.002]


def test_segment_parallel_keeps_timeline_order_and_monotonic_progress(source, monkeypatch):
    monkeypatch.setenv("DOCUVIDEO_VLM_CONCURRENCY", "2")
    entered = Barrier(2)
    batched = []
    progresses = []

    class MediaStub:
        def visual_samples(self, *_):
            return 8, [(t, bytes([0 if t < 4 else 240]) * 16) for t in range(8)]

        def jpegs_at(self, path, times, cancel, *, max_edge):
            batched.append((times, max_edge))
            return {t: bytes([t]) for t in times}

    class Provider:
        def infer(self, operation, payload):
            entered.wait(timeout=3)
            return {"reasonType": "keep", "reason": "fixture",
                    "sceneSummary": str(payload["srcIn"]), "confidence": 1}

    value = segment_video(MediaStub(), source, Provider(), allow_fallback=False,
                          progress=lambda _, percent, message: progresses.append(percent))
    assert batched == [([0, 2, 3, 4, 6, 7], 320)]
    assert [segment["sceneSummary"] for segment in value["segments"]] == ["0", "4"]
    assert progresses == sorted(progresses) and progresses[-1] == 99


def test_style_parallel_preprocessing_returns_results_in_input_order(monkeypatch):
    from docuvideo_sidecar.pipeline import style

    monkeypatch.setenv("DOCUVIDEO_STYLE_CONCURRENCY", "2")
    entered = Barrier(2)
    progresses = []

    class MediaStub:
        def probe(self, path, cancel):
            return {"hasVideo": True, "hasAudio": False, "duration": int(path)}

    def cuts(media, path, info, threshold, cancel):
        entered.wait(timeout=3)
        return [i / 2 for i in range(1, int(path) + 1)], None, None

    monkeypatch.setattr(style, "_video_stats", cuts)
    monkeypatch.setattr(style, "_cover_stats", lambda *_: None)
    output = analyze_style(MediaStub(), {"videoPaths": ["3", "2"], "useModel": False},
                           progress=lambda _, percent, message: progresses.append(percent))
    videos = output["styleProfile"]["features"]["videos"]
    assert [video["cutCount"] for video in videos] == [3, 2]
    assert progresses == sorted(progresses) and progresses[-1] == 99


def test_x264_options_apply_to_software_and_hardware_fallback_plan(media, source, segments, tmp_path):
    edl = from_request({"segments": segments}, 4)
    out = tmp_path / "output.mp4"
    software = media.build_render_plan(source, edl, out, preset="slow", crf=17)
    hardware = media.build_render_plan(source, edl, out, encoder="h264_videotoolbox",
                                       preset="slow", crf=17)
    assert software["x264Options"] == hardware["x264Options"] == ["-preset", "slow", "-crf", "17"]
    assert "-preset" in software["args"] and "-preset" not in hardware["args"]
    with pytest.raises(SidecarError):
        media.build_render_plan(source, edl, out, crf=52)


def test_fingerprint_and_probe_cache_invalidate_on_file_change(media, source, tmp_path, monkeypatch):
    path = tmp_path / "changing.mp4"
    path.write_bytes(source.read_bytes())
    ffprobe_calls = []
    original_run = media.run

    def track(argv, **kwargs):
        if argv[0] == media.config.ffprobe:
            ffprobe_calls.append(argv)
        return original_run(argv, **kwargs)

    media.run = track
    assert media.probe(path) == media.probe(path)
    assert len(ffprobe_calls) == 1
    old = fingerprint(path)
    original_open = Path.open

    def count_reads(filename, *args, **kwargs):
        if filename == path:
            raise AssertionError("cache hit reopened the input")
        return original_open(filename, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", count_reads)
        assert fingerprint(path) == old
    with path.open("ab") as stream:
        stream.write(b"changed")
    assert fingerprint(path) != old
    assert media.probe(path)["hasVideo"]
    assert len(ffprobe_calls) == 2


def test_fused_scan_reuses_decode_without_changing_scene_samples(source, tmp_path):
    media = Media(Config(work_dir=tmp_path))
    expected = media.visual_samples(source, .75)
    commands = []
    original_run = media.run

    def track(argv, **kwargs):
        commands.append(argv)
        return original_run(argv, **kwargs)

    media.run = track
    with media.visual_evidence(source, .75, max_edge=768) as (duration, samples, fetch):
        assert (duration, samples) == expected
        times = [t for t, _ in samples[:4]]
        frames = fetch(times)
        assert list(frames) == times
        assert all(frame.startswith(b"\xff\xd8") for frame in frames.values())
    assert len(commands) == 1
    assert frames == {t: media.jpeg_at(source, t, max_edge=768) for t in times}
    assert not list((tmp_path / "tmp").glob("task-*"))


def test_parallel_style_fatal_error_cancels_other_video(monkeypatch):
    from docuvideo_sidecar.pipeline import style
    from docuvideo_sidecar.runner import check_cancel

    monkeypatch.setenv("DOCUVIDEO_STYLE_CONCURRENCY", "2")
    entered = Barrier(2)
    stopped = Event()

    class MediaStub:
        def probe(self, path, cancel):
            return {"hasVideo": True, "hasAudio": False, "duration": 2}

    def cuts(media, path, info, threshold, cancel):
        entered.wait(timeout=3)
        if path == "failed":
            raise SidecarError("FFMPEG_NOT_FOUND", "fixture executable unavailable")
        try:
            wait_for(cancel.is_set, seconds=3)
            check_cancel(cancel)
        finally:
            stopped.set()

    monkeypatch.setattr(style, "_video_stats", cuts)
    with pytest.raises(SidecarError) as exc:
        analyze_style(MediaStub(), {"videoPaths": ["failed", "other"], "useModel": False})
    assert exc.value.code == "FFMPEG_NOT_FOUND"
    assert stopped.is_set()


def test_runtime_revision_changes_on_venv_package_upgrade(tmp_path):
    from docuvideo_sidecar.pipeline.cache import runtime_revision

    interpreter = tmp_path / "bin/python"
    interpreter.parent.mkdir()
    interpreter.touch()
    metadata = tmp_path / "lib/python3.12/site-packages/faster_whisper-1.dist-info/METADATA"
    metadata.parent.mkdir(parents=True)
    metadata.write_text("Version: 1")
    original = runtime_revision(interpreter, "faster_whisper")
    metadata.write_text("Version: 2.0")
    assert runtime_revision(interpreter, "faster_whisper") != original
