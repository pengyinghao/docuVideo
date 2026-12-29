import math
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Protocol
from urllib.error import HTTPError, URLError

from ..callback import loopback_post
from ..contracts import number
from ..errors import SidecarError, require
from ..media.ffmpeg import publish_file
from ..runner import CommandFailed, check_cancel
from .providers import provider_error

VOICES = tuple(
    {"id": identifier, "name": name, "description": description, "modelHint": model,
     "rightsVerified": False}
    for identifier, name, description, model in (
        ("zh-documentary", "纪录片旁白", "平稳、中低音预置声线槽位", "CosyVoice"),
        ("zh-conversation", "口语旁白", "轻松、清晰预置声线槽位", "CosyVoice"),
        ("zh-gentle", "轻柔解说", "柔和、从容预置声线槽位", "Kokoro"),
        ("zh-bright", "明亮解说", "干净、节奏鲜明预置声线槽位", "MeloTTS"),
    )
)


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
    voice_id = "zh-gentle"

    def __init__(self, config, media=None):
        self.config = config
        self.media = media
        self.model = Path(config.piper_model).expanduser().resolve() if config.piper_model else None

    def ready(self):
        if self.model is None:
            return False
        directory = self.model.parent
        return bool(shutil.which(self.config.piper_bin) and all(path.is_file() for path in (
            self.model, Path(str(self.model) + ".json"), directory / "bert/vocab.txt",
            *(directory / "g2pW" / name for name in
              ("g2pw.onnx", "config.py", "MONOPHONIC_CHARS.txt", "POLYPHONIC_CHARS.txt",
               "bopomofo_to_pinyin_wo_tune_dict.json", "char_bopomofo_dict.json",
               "bert-base-chinese_s2t_dict.txt")),
        )))

    def synthesize(self, text, voice_id, params, output, *, cancel_event=None):
        require(voice_id == self.voice_id and self.ready(), "Local Piper preset missing", "MODEL_MISSING")
        for word, replacement in sorted(params.get("pronunciations", {}).items(),
                                        key=lambda item: -len(item[0])):
            if word:
                text = text.replace(word, replacement)
        # The caller controls the output basename, so reserve a dedicated workspace.
        with TemporaryDirectory(dir=output.parent) as directory:
            source, wave = Path(directory) / "text.txt", Path(directory) / "voice.wav"
            source.write_text(text, encoding="utf-8")
            args = [str(Path(shutil.which(self.config.piper_bin)).resolve()), "-m", str(self.model),
                    "-i", str(source), "-f", str(wave), "--extra-models-dir", str(self.model.parent),
                    "--length-scale", str(1 / params.get("speed", 1)),
                    "--sentence-silence", str(params.get("pauseMs", 0) / 1000)]
            env = os.environ | {"HF_HOME": str(self.config.work_dir.resolve() / "hf"),
                                "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
                                "PYTHONDONTWRITEBYTECODE": "1"}
            try:
                self.media.run(args, cwd=self.model.parent, env=env, timeout=90,
                               cancel_event=cancel_event, missing_code="MODEL_MISSING")
            except CommandFailed as exc:
                raise provider_error(exc.stderr) from exc
            except SidecarError as exc:
                if exc.code == "PROCESS_TIMEOUT":
                    raise SidecarError("INFERENCE_UNAVAILABLE", "Piper synthesis timed out") from exc
                raise
            pitch = params.get("pitch", 0)
            filters = ["-af", f"asetrate=22050*{2 ** (pitch / 12)},aresample=22050,"
                       f"atempo={2 ** (-pitch / 12)}"] if pitch else []
            self.media.ffmpeg([*self.media.local_input(wave), *filters, str(output)],
                              cancel_event=cancel_event)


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
               cancel_event=None):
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
    require(voice_id in {voice["id"] for voice in VOICES}, "Unknown preset voice")
    if fallback_voice_id:
        require(fallback_voice_id in {voice["id"] for voice in VOICES}, "Unknown fallback preset")
    path = Path(out_path).resolve()
    require(path.suffix.lower() in (".wav", ".mp3"), "Voice output must be WAV or MP3")
    path.parent.mkdir(parents=True, exist_ok=True)
    require(not path.exists(), "Use a new segment revision output path", "INVALID_TRANSITION")
    with TemporaryDirectory(dir=path.parent) as work:
        staged = Path(work) / path.name
        check_cancel(cancel_event)
        def generate(preset):
            if isinstance(provider, PiperProvider):
                provider.synthesize(segment["text"], preset, params, staged, cancel_event=cancel_event)
            else:
                provider.synthesize(segment["text"], preset, params, staged)

        try:
            generate(voice_id)
        except SidecarError as exc:
            if not fallback_voice_id or exc.code not in (
                "MODEL_MISSING", "MEMORY_INSUFFICIENT", "INFERENCE_UNAVAILABLE",
            ):
                raise
            check_cancel(cancel_event)
            voice_id = fallback_voice_id
            staged.unlink(missing_ok=True)
            generate(voice_id)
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
            **({"modelVersion": "piper:zh_CN-huayan-medium"} if isinstance(provider, PiperProvider) else {})}
