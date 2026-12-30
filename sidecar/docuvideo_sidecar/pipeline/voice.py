from hashlib import sha256
import json
import math
import os
import shutil
import sys
from pathlib import Path
from typing import Protocol
from urllib.error import HTTPError, URLError

from ..callback import loopback_post
from ..contracts import number
from ..errors import SidecarError, require
from ..media.ffmpeg import publish_file
from ..model_worker import kokoro_worker, piper_worker
from ..models import all_files, manifest, model_status, safe_path
from ..lifecycle import staging_directory
from ..runner import CommandFailed, ProcessRunner, check_cancel
from .cache import DiskCache, file_revision, runtime_revision
from .ingest import fingerprint
from .providers import provider_error

DEFAULT_VOICE = "voice-docu-male"
VOICES = (
    {"id": DEFAULT_VOICE, "name": "纪录片旁白", "description": "平稳、中低音纪录片旁白",
     "status": "preset", "sourceModel": "piper:zh_CN-huayan-medium"},
    {"id": "voice-warm-female", "name": "温暖女声", "description": "温和解说声线槽位",
     "status": "unverified", "sourceModel": None},
    {"id": "voice-casual-host", "name": "口语主持", "description": "轻松口语声线槽位",
     "status": "unverified", "sourceModel": None},
    {"id": "voice-news-anchor", "name": "新闻播报", "description": "新闻播报声线槽位",
     "status": "unverified", "sourceModel": None},
)


def kokoro_model():
    return next((model for model in manifest() if model["id"] == "kokoro-zh"), None)


def preset_voices():
    kokoro = kokoro_model()
    catalog = {voice["id"]: voice | {"licenseStatus": "unverified"} for voice in VOICES}
    if kokoro:
        for voice in kokoro["voices"]:
            catalog[voice["id"]] = catalog[voice["id"]] | voice | {
                "status": "preset", "description": voice["style"],
                "sourceModel": f"kokoro:{voice['speaker']}", "modelId": kokoro["id"],
                "license": kokoro["license"], "licenseStatus": "verified",
                "source": kokoro["source"], "version": kokoro["version"],
            }
    return catalog


def voice_catalog(piper, kokoro):
    available = {DEFAULT_VOICE: piper.ready()}
    if kokoro.ready():
        available.update(dict.fromkeys(kokoro.voices, True))
    return [voice | {"available": available.get(voice["id"], False)}
            for voice in preset_voices().values()]


def apply_pronunciations(text, params):
    for word, replacement in sorted(params.get("pronunciations", {}).items(),
                                    key=lambda item: -len(item[0])):
        if word:
            text = text.replace(word, replacement)
    return text


def render_voice(media, wave, output, pitch, sample_rate, cancel_event):
    filters = ["-af", f"asetrate={sample_rate}*{2 ** (pitch / 12)},aresample={sample_rate},"
               f"atempo={2 ** (-pitch / 12)}"] if pitch else []
    media.ffmpeg([*media.local_input(wave), *filters, str(output)], cancel_event=cancel_event)


class TTSProvider(Protocol):
    def synthesize(self, text: str, voice_id: str, params: dict, output: Path) -> None: ...


class LocalTTSProvider:
    def __init__(self, url):
        self.url = url

    def synthesize(self, text, voice_id, params, output):
        require(self.url, "Local TTS is not configured", "MODEL_MISSING")
        try:
            data = loopback_post(self.url, {
                "text": text, "voiceId": voice_id, "params": params,
                "format": output.suffix[1:],
            }, timeout=60)
        except (HTTPError, URLError, OSError, MemoryError) as exc:
            raise provider_error(exc) from exc
        require(data, "TTS returned empty audio", "INFERENCE_UNAVAILABLE")
        output.write_bytes(data)


class PiperProvider:
    voice_id = DEFAULT_VOICE

    def __init__(self, config, media=None):
        self.config = config
        self.media = media
        self.cache = DiskCache(config, "piper")
        self.model = Path(config.piper_model).expanduser().resolve() if config.piper_model else None

    def executable(self):
        binary = shutil.which(self.config.piper_bin)
        if binary or self.config.piper_bin != "piper":
            return binary
        piper = Path(sys.executable).parent / "piper"
        binary = shutil.which(str(piper))
        if not binary and self.config.asr_python:
            binary = shutil.which(str(Path(self.config.asr_python).expanduser().parent / "piper"))
        return binary

    def worker_python(self, executable):
        if os.environ.get("DOCUVIDEO_PIPER_PERSISTENT", "1") == "0":
            return None
        # Only reuse the installed Python launcher. Custom binaries and wrapper
        # scripts keep their CLI behavior, including custom synthesis defaults.
        with executable.open("rb") as stream:
            header = stream.read(512)
        first_line = header.split(b"\n", 1)[0]
        if not first_line.startswith(b"#!") or b"from piper_tts.__main__ import main" not in header:
            return None
        interpreter = Path(os.fsdecode(first_line[2:]))
        runtime = shutil.which(self.config.asr_python or sys.executable)
        if (runtime and interpreter.is_absolute() and os.access(interpreter, os.X_OK)
                and interpreter.parent.resolve() == Path(runtime).parent.resolve()):
            return interpreter
        return None

    def resources(self):
        directory = self.model.parent
        bert = directory / "g2pW/bert"
        if not bert.is_dir():  # Older explicitly configured Piper directory.
            bert = directory / "bert"
        return (
            self.model, Path(str(self.model) + ".json"), bert / "vocab.txt", bert / "config.json", bert / "tokenizer_config.json",
            *(directory / "g2pW" / name for name in
              ("g2pw.onnx", "config.py", "MONOPHONIC_CHARS.txt", "POLYPHONIC_CHARS.txt",
               "bopomofo_to_pinyin_wo_tune_dict.json", "char_bopomofo_dict.json",
               "bert-base-chinese_s2t_dict.txt")),
        )

    def ready(self):
        return bool(self.model and self.executable() and all(path.is_file() for path in self.resources()))

    def synthesize(self, text, voice_id, params, output, *, cancel_event=None):
        require(voice_id == self.voice_id and self.ready(), "Download the Piper Huayan model and install the local Piper runtime", "MODEL_MISSING")
        check_cancel(cancel_event)
        text = apply_pronunciations(text, params)
        executable = Path(self.executable()).resolve()
        python = self.worker_python(executable)
        runtime = runtime_revision(python, "piper_tts") if python else None
        resources = self.resources()
        revisions = tuple(file_revision(path) for path in (executable, *resources))
        assets = tuple(fingerprint(path, cancel_event) for path in resources)
        key = (voice_id, "wav", sha256(text.encode("utf-8")).hexdigest(),
               params.get("speed", 1), params.get("pauseMs", 0), assets, revisions[0], runtime)
        # The caller controls the output basename, so reserve a dedicated workspace.
        with staging_directory(self.config.work_dir, output.parent) as directory:
            source, wave = Path(directory) / "text.txt", Path(directory) / "voice.wav"
            cached = self.cache.get(key)
            if cached is not None:
                wave.write_bytes(cached)
            else:
                source.write_text(text, encoding="utf-8")
                args = [str(executable), "-m", str(self.model),
                        "-i", str(source), "-f", str(wave), "--extra-models-dir", str(self.model.parent),
                        "--length-scale", str(1 / params.get("speed", 1)),
                        "--sentence-silence", str(params.get("pauseMs", 0) / 1000)]
                env = os.environ | {"HF_HOME": str(self.config.models_dir / "tts/piper-huayan/hf"),
                                    "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
                                    "PYTHONDONTWRITEBYTECODE": "1"}
                try:
                    if python is None:
                        self.media.run(args, cwd=self.model.parent, env=env, timeout=90,
                                       cancel_event=cancel_event, missing_code="MODEL_MISSING")
                    else:
                        piper_worker.request(
                            [str(python), "-B", "-m", "docuvideo_sidecar.piper_worker", str(self.model)],
                            (revisions, runtime, env["HF_HOME"]),
                            [str(source), str(wave), params.get("speed", 1), params.get("pauseMs", 0)],
                            timeout=90, cancel_event=cancel_event, env=env, cwd=self.model.parent,
                        )
                except CommandFailed as exc:
                    raise provider_error(exc.stderr) from exc
                except SidecarError as exc:
                    if exc.code == "PROCESS_TIMEOUT":
                        raise SidecarError("INFERENCE_UNAVAILABLE", "Piper synthesis timed out") from exc
                    raise
                if (wave.stat().st_size <= self.cache.max_bytes
                        and revisions == tuple(file_revision(path) for path in (executable, *resources))):
                    self.cache.put(key, wave.read_bytes(), cancel_event)
            render_voice(self.media, wave, output, params.get("pitch", 0), 22050, cancel_event)


class KokoroProvider:
    def __init__(self, config, media=None):
        self.config = config
        self.media = media
        self.cache = DiskCache(config, "kokoro")
        self.model = kokoro_model()
        self.voices = {voice["id"]: voice for voice in self.model["voices"]} if self.model else {}
        self.python = config.asr_python or ("" if getattr(sys, "frozen", False) else sys.executable)

    def ready(self):
        if not self.python or not self.model or not model_status(
            self.config.models_dir, self.model, show_active=False,
        )["installed"]:
            return False
        try:
            ProcessRunner()([self.python, "-B", "-c", "import sherpa_onnx; import docuvideo_sidecar"],
                            timeout=5, missing_code="MODEL_MISSING")
        except (SidecarError, OSError):
            return False
        return True

    def synthesize(self, text, voice_id, params, output, *, cancel_event=None):
        check_cancel(cancel_event)
        require(voice_id in self.voices and self.python and model_status(
            self.config.models_dir, self.model, show_active=False,
        )["installed"], "Download kokoro-zh and install the local sherpa-onnx runtime", "MODEL_MISSING")
        model_path = safe_path(self.config.models_dir, self.model["files"][0]["path"]).parent
        request_data = {
            "text": apply_pronunciations(text, params), "speakerId": self.voices[voice_id]["speakerId"],
            "speed": params.get("speed", 1), "pauseMs": params.get("pauseMs"),
        }
        request_json = json.dumps(request_data, ensure_ascii=False)
        resources = tuple(safe_path(self.config.models_dir, asset["path"])
                          for asset in all_files(self.model) if not asset.get("outputs"))
        revisions = tuple(file_revision(path) for path in resources)
        assets = tuple(fingerprint(path, cancel_event) for path in resources)
        interpreter = shutil.which(self.python)
        require(interpreter, "Kokoro runtime unavailable", "MODEL_MISSING")
        runtime = runtime_revision(interpreter, "sherpa_onnx")
        persistent = os.environ.get("DOCUVIDEO_KOKORO_PERSISTENT", "1") != "0"
        key = (voice_id, "wav", sha256(request_json.encode("utf-8")).hexdigest(),
               assets, runtime, persistent)
        with staging_directory(self.config.work_dir, output.parent) as directory:
            request, wave = Path(directory) / "request.json", Path(directory) / "voice.wav"
            cached = self.cache.get(key)
            if cached is not None:
                wave.write_bytes(cached)
            else:
                command = [self.python, "-B", "-m", "docuvideo_sidecar.kokoro_worker", str(model_path)]
                request.write_text(request_json, encoding="utf-8")
                try:
                    if persistent:
                        kokoro_worker.request(
                            [*command, "--serve"], (revisions, runtime),
                            [str(request), str(wave)], timeout=90, cancel_event=cancel_event,
                        )
                    else:
                        require(self.ready(), "Install the local sherpa-onnx runtime", "MODEL_MISSING")
                        self.media.run([*command, str(request), str(wave)], timeout=90,
                                       cancel_event=cancel_event, missing_code="MODEL_MISSING")
                except CommandFailed as exc:
                    raise provider_error(exc.stderr) from exc
                except SidecarError as exc:
                    if exc.code == "PROCESS_TIMEOUT":
                        raise SidecarError("INFERENCE_UNAVAILABLE", "Kokoro synthesis timed out") from exc
                    raise
                if (wave.stat().st_size <= self.cache.max_bytes
                        and revisions == tuple(file_revision(path) for path in resources)):
                    self.cache.put(key, wave.read_bytes(), cancel_event)
            render_voice(self.media, wave, output, params.get("pitch", 0), 24000, cancel_event)


def naturalness_check(media, path, text="", cancel_event=None):
    info = media.probe(path, cancel_event)
    require(info["hasAudio"], "Voice audio stream required", "INVALID_MEDIA")
    pcm = media.pcm(path, cancel_event)
    require(pcm, "Empty voice audio", "INVALID_MEDIA")
    levels = []
    for i in range(0, len(pcm), 800):
        block = pcm[i:i + 800]
        rms = math.sqrt(sum(sample * sample for sample in block) / len(block)) / 32768
        levels.append(20 * math.log10(max(0.00001, rms)))
    silence = sum(level < -45 for level in levels) / len(levels)
    voiced = [level for level in levels if level >= -45]
    spread = max(voiced) - min(voiced) if voiced else 0
    spoken = info["duration"] * (1 - silence)
    speed = sum(char.isalnum() for char in text) / spoken if text and spoken else None
    clipped = sum(abs(sample) >= 32760 for sample in pcm) / len(pcm)
    score = max(0, 100 - 65 * silence - 15 * (spread < 1) - 15 * (clipped > 0.005)
                - 10 * (speed is not None and not 2 <= speed <= 6))
    return {
        "duration": info["duration"], "silenceRatio": round(silence, 4),
        "loudnessRangeDb": round(spread, 2), "estimatedCharsPerSec": speed,
        "clippingRatio": round(clipped, 4), "score": round(score, 1),
        "status": "review" if score >= 70 else "needsWork", "requiresListening": True,
    }


def synthesize(media, segment, voice_id, params, out_path, provider, *, fallback_voice_id=None,
               voice_rights_approved=False, cancel_event=None, fallback_provider=None):
    require(segment.get("confirmed") is True and isinstance(segment.get("text"), str)
            and segment["text"].strip(), "Confirmed original script required", "INVALID_TRANSITION")
    require(segment.get("locked") is not True, "Segment is locked", "INVALID_TRANSITION")
    require(isinstance(params, dict) and set(params) <= {"speed", "pitch", "pauseMs", "pronunciations"},
            "Only preset voice parameters are supported")
    if "speed" in params:
        number(params["speed"], 0.25, 4, "speed")
    if "pitch" in params:
        number(params["pitch"], -24, 24, "pitch")
    if "pauseMs" in params:
        number(params["pauseMs"], 0, 5000, "pauseMs")
    if "pronunciations" in params:
        pronunciations = params["pronunciations"]
        require(isinstance(pronunciations, dict) and all(
            isinstance(word, str) and isinstance(reading, str)
            for word, reading in pronunciations.items()
        ), "pronunciations must map words to text readings")
    presets = preset_voices()
    for preset in (voice_id,) if fallback_voice_id is None else (voice_id, fallback_voice_id):
        require(isinstance(preset, str) and preset in presets, "Unknown preset voice")
        require(preset == DEFAULT_VOICE or presets[preset]["licenseStatus"] == "verified"
                or voice_rights_approved is True,
                "Voice slot requires an approved rights snapshot", "VOICE_UNVERIFIED")
    path = Path(out_path).resolve()
    require(path.suffix.lower() in (".wav", ".mp3"), "Voice output must be WAV or MP3")
    path.parent.mkdir(parents=True, exist_ok=True)
    require(not path.exists(), "Use a new segment revision output path", "INVALID_TRANSITION")
    with staging_directory(media.config.work_dir, path.parent) as work:
        staged = Path(work) / path.name
        check_cancel(cancel_event)
        def generate(preset, selected_provider):
            require(selected_provider is not None, "Voice provider is not configured", "MODEL_MISSING")
            if isinstance(selected_provider, (PiperProvider, KokoroProvider)):
                selected_provider.synthesize(segment["text"], preset, params, staged,
                                             cancel_event=cancel_event)
            else:
                selected_provider.synthesize(segment["text"], preset, params, staged)

        try:
            generate(voice_id, provider)
        except SidecarError as exc:
            if not fallback_voice_id or exc.code not in (
                "MODEL_MISSING", "MEMORY_INSUFFICIENT", "INFERENCE_UNAVAILABLE",
            ):
                raise
            check_cancel(cancel_event)
            voice_id = fallback_voice_id
            staged.unlink(missing_ok=True)
            if fallback_provider is not None:
                provider = fallback_provider
            generate(voice_id, provider)
        check_cancel(cancel_event)
        info = media.probe(staged, cancel_event)
        expected_codec = (info["audioCodec"] or "").startswith(
            "pcm_" if path.suffix.lower() == ".wav" else "mp3"
        )
        require(not info["hasVideo"] and expected_codec, "Provider returned an unexpected audio format",
                "INFERENCE_UNAVAILABLE")
        quality = naturalness_check(media, staged, segment["text"], cancel_event)
        available = segment.get("availableSec")
        if available is not None:
            quality["overrunsSegment"] = quality["duration"] > available
        check_cancel(cancel_event)
        publish_file(staged, path)
    return {"segmentId": segment["id"], "voiceId": voice_id, "path": str(path), "quality": quality,
            **({"modelVersion": presets[voice_id]["sourceModel"]}
               if isinstance(provider, (PiperProvider, KokoroProvider)) else {})}
