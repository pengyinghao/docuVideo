import json
import shutil
import sys
from pathlib import Path
from threading import Event

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.pipeline.cache import ByteCache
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
    cache = ByteCache(4096)
    provider = FasterWhisperProvider(model, cache=cache, reset_context=True)
    first = provider.transcribe(audio)
    first[0]["text"] = "modified"
    assert provider.transcribe(copy)[0]["text"] == "原始"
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
    provider.synthesize("原始", provider.voice_id, {"speed": 1}, second)
    assert second.read_bytes() == b"audio" and len(calls) == 1
    provider.synthesize("原始", provider.voice_id, {"speed": 1.2}, second)
    model.write_bytes(b"new")
    provider.synthesize("原始", provider.voice_id, {"speed": 1.2}, second)
    assert len(calls) == 3
    assert not list((tmp_path / "tmp").glob("task-*"))
