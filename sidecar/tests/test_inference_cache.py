import json
import shutil
import sys
from pathlib import Path
from threading import Event

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.pipeline.cache import DiskCache
from docuvideo_sidecar.pipeline.subtitle import ASR_FILES, FasterWhisperProvider
from docuvideo_sidecar.pipeline.voice import PiperProvider


def test_asr_cache_reuses_content_and_respects_model_context_and_cancellation(tmp_path, monkeypatch):
    monkeypatch.setenv("DOCUVIDEO_ASR_PERSISTENT", "0")
    model = tmp_path / "asr"
    model.mkdir()
    for name in ASR_FILES:
        (model / name).touch()
    audio = tmp_path / "a.wav"
    audio.write_bytes(b"fixture")
    copy = tmp_path / "b.wav"
    shutil.copyfile(audio, copy)
    calls = []

    class Worker:
        def __call__(self, argv, **_):
            calls.append(argv)
            return json.dumps([{"text": "原始", "start": 0, "end": 1}]).encode()

    monkeypatch.setattr("docuvideo_sidecar.pipeline.subtitle.ProcessRunner", Worker)
    monkeypatch.setattr(FasterWhisperProvider, "ready", lambda _: True)
    cache = DiskCache(Config(work_dir=tmp_path), "asr")
    provider = FasterWhisperProvider(model, cache=cache, reset_context=True)
    first = provider.transcribe(audio)
    first[0]["text"] = "modified"
    reopened = FasterWhisperProvider(model, cache=DiskCache(Config(work_dir=tmp_path), "asr"),
                                    reset_context=True)
    assert reopened.transcribe(copy)[0]["text"] == "原始"
    assert len(calls) == 1
    event = Event()
    event.set()
    with pytest.raises(SidecarError) as error:
        provider.transcribe(audio, event)
    assert error.value.code == "CANCELLED"
    (model / "model.bin").write_bytes(b"different revision")
    provider.transcribe(audio)
    FasterWhisperProvider(model, cache=cache).transcribe(audio)
    assert len(calls) == 3


def test_piper_cache_isolates_outputs_and_invalidates_speech_parameters(tmp_path, monkeypatch):
    model = tmp_path / "voice.onnx"
    model.touch()
    calls = []

    class Media:
        def run(self, command, **_):
            calls.append(command)
            Path(command[command.index("-f") + 1]).write_bytes(b"audio")

    monkeypatch.setattr(PiperProvider, "ready", lambda _: True)
    monkeypatch.setattr(PiperProvider, "executable", lambda _: sys.executable)
    monkeypatch.setattr(PiperProvider, "resources", lambda _: (model,))
    monkeypatch.setattr("docuvideo_sidecar.pipeline.voice.render_voice",
                        lambda media, wave, out, *args: shutil.copyfile(wave, out))
    provider = PiperProvider(Config(work_dir=tmp_path, piper_model=str(model)), Media())
    first, second = tmp_path / "a.wav", tmp_path / "b.wav"
    provider.synthesize("原始", provider.voice_id, {"speed": 1}, first)
    first.write_bytes(b"modified")
    provider = PiperProvider(provider.config, Media())
    provider.synthesize("原始", provider.voice_id, {"speed": 1}, second)
    assert second.read_bytes() == b"audio" and len(calls) == 1
    provider.synthesize("原始", provider.voice_id, {"speed": 1.2}, second)
    model.write_bytes(b"new")
    provider.synthesize("原始", provider.voice_id, {"speed": 1.2}, second)
    assert len(calls) == 3
    assert not list((tmp_path / "tmp").glob("task-*"))


def test_disk_cache_survives_process_exit_and_serializes_concurrent_writes(tmp_path):
    import subprocess

    script = """
import sys
from pathlib import Path
from docuvideo_sidecar.config import Config
from docuvideo_sidecar.pipeline.cache import DiskCache
cache = DiskCache(Config(work_dir=Path(sys.argv[1])), 'asr')
cache.put(sys.argv[2], sys.argv[2].encode(), None)
assert cache.get(sys.argv[2]) == sys.argv[2].encode()
"""
    children = [subprocess.Popen([sys.executable, "-B", "-c", script, str(tmp_path), str(i)])
                for i in range(4)]
    assert [child.wait(timeout=15) for child in children] == [0] * 4
    cache = DiskCache(Config(work_dir=tmp_path), "asr")
    assert [cache.get(str(i)) for i in range(4)] == [b"0", b"1", b"2", b"3"]
    assert cache.get(("different-options", "0")) is None
    assert DiskCache(Config(work_dir=tmp_path), "alignment").get("0") is None


def test_disk_cache_capacity_expiry_corruption_and_symlinks(tmp_path):
    import os
    import time

    config = Config(work_dir=tmp_path, cache_max_mib=1)
    cache = DiskCache(config, "asr")
    other = DiskCache(config, "alignment")
    directory = tmp_path / "cache" / "inference"
    cache.put("older", b"a" * 400_000, None)
    other.put("second", b"b" * 400_000, None)
    older = directory / cache._name("older")
    second = directory / other._name("second")
    now = time.time()
    os.utime(older, (now - 2, now - 2))
    os.utime(second, (now - 1, now - 1))
    assert cache.get("older") is not None
    cache.put("third", b"c" * 400_000, None)
    assert not second.exists()
    assert cache.cleanup()["bytes"] <= 1024**2

    older.write_bytes(b"truncated")
    assert cache.get("older") is None and not older.exists()
    cache.put("older", b"recalculated", None)
    assert cache.get("older") == b"recalculated"
    original = older.read_bytes()
    older.write_bytes(b"x" + original[1:])
    assert cache.get("older") is None
    cache.put("older", b"expired", None)
    os.utime(older, (1, 1))
    assert cache.get("older") is None

    outside = tmp_path / "untouched"
    outside.write_bytes(b"protected")
    older.symlink_to(outside)
    temporary = directory / ".writer.tmp"
    temporary.touch()
    assert cache.get("older") is None
    cache.cleanup()
    assert older.is_symlink() and temporary.exists() and outside.read_bytes() == b"protected"

    link_work = tmp_path / "linked-root"
    link_work.mkdir()
    (link_work / "cache").symlink_to(outside.parent, target_is_directory=True)
    protected = DiskCache(Config(work_dir=link_work), "asr")
    protected.put("key", b"ignored", None)
    assert protected.get("key") is None and not (outside.parent / "inference").exists()


def test_alignment_cache_reopens_and_tracks_text_words_and_mapping(media, tmp_path, monkeypatch):
    from docuvideo_sidecar.pipeline import subtitle

    audio = tmp_path / "episode-a.wav"
    copy = tmp_path / "episode-b.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=d=2", str(audio)])
    shutil.copyfile(audio, copy)
    calls = []
    real_align = subtitle.anchor_to_asr

    def align(*args, **kwargs):
        calls.append(True)
        return real_align(*args, **kwargs)

    class Provider:
        end = 0.9

        def transcribe(self, path, cancel_event):
            return [{"text": "山谷", "start": 0.2, "end": self.end,
                     "words": [{"text": "山谷", "start": 0.2, "end": self.end}]}]

    monkeypatch.setattr(subtitle, "anchor_to_asr", align)
    config = Config(work_dir=tmp_path)
    provider = Provider()
    payload = {"confirmed": True, "checkAsr": True, "audioPath": str(audio), "text": "山谷"}

    def run(request):
        return subtitle.align_segment(media, request, provider=provider, cache=DiskCache(config, "alignment"))

    original = run(payload)
    assert len(calls) == 1
    assert run(payload | {"audioPath": str(copy)}) == original
    assert len(calls) == 1
    run(payload | {"text": "山谷。"})
    run(payload | {"outputStart": 1})
    provider.end = 1.2
    run(payload)
    assert len(calls) == 4
    entry = max((tmp_path / "cache" / "inference").glob("*.entry"),
                key=lambda path: path.stat().st_mtime_ns)
    entry.write_bytes(b"broken")
    run(payload)
    assert len(calls) == 5
