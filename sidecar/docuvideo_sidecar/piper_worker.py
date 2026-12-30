"""Reuse the pinned Python Piper runtime across different narration segments."""
from pathlib import Path
import sys
import wave

from .model_worker import serve
from .runner import check_cancel


def load_model(model_path):
    from piper_tts import PiperVoice

    path = Path(model_path)
    return PiperVoice.load(path, download_dir=path.parent)


def synthesize(voice, source, output, speed, pause_ms, *, cancel_event=None):
    from piper_tts import SynthesisConfig

    config = SynthesisConfig(length_scale=1 / speed, sentence_silence=pause_ms / 1000)
    with Path(source).open(encoding="utf-8") as lines, wave.open(output, "wb") as wav:
        wav.setparams((1, 2, voice.config.sample_rate, 0, "NONE", "not compressed"))
        first = True
        for line in lines:
            if not line.strip():
                continue
            check_cancel(cancel_event)
            for chunk in voice.synthesize(line.strip(), config):
                check_cancel(cancel_event)
                if not first and pause_ms:
                    wav.writeframes(b"\0" * (2 * int(chunk.sample_rate * config.sentence_silence)))
                first = False
                wav.writeframes(chunk.audio_int16_bytes)


if __name__ == "__main__":
    serve(load_model, synthesize, sys.argv[1])
