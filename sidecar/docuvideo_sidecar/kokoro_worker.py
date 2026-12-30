"""Isolated Kokoro runtime with one-shot and reusable modes."""
import json
import re
import sys
import wave
from pathlib import Path

from .model_worker import serve
from .runner import check_cancel


def load_model(model_path):
    import sherpa_onnx as sherpa

    model_path = Path(model_path)
    model = sherpa.OfflineTtsKokoroModelConfig(
        model=str(model_path / "model.int8.onnx"),
        voices=str(model_path / "voices.bin"),
        tokens=str(model_path / "tokens.txt"),
        lexicon=",".join(str(model_path / name) for name in ("lexicon-us-en.txt", "lexicon-zh.txt")),
    )
    config = sherpa.OfflineTtsConfig(
        model=sherpa.OfflineTtsModelConfig(kokoro=model, num_threads=2),
        rule_fsts=",".join(str(model_path / name) for name in
                           ("date-zh.fst", "number-zh.fst", "phone-zh.fst")),
    )
    if not config.validate():
        raise ValueError("Invalid Kokoro model configuration")
    return sherpa.OfflineTts(config)


def synthesize(tts, request_path, output, *, cancel_event=None):
    import numpy as np
    import sherpa_onnx as sherpa

    request = json.loads(Path(request_path).read_text(encoding="utf-8"))
    voice = sherpa.GenerationConfig()
    voice.sid = request["speakerId"]
    voice.speed = request["speed"]

    pause_ms = request.get("pauseMs")
    sentences = [request["text"]] if pause_ms is None else [
        sentence for sentence in re.split(r"(?<=[。！？!?])|\n+", request["text"]) if sentence.strip()
    ]
    with wave.open(str(output), "wb") as wav:
        wav.setparams((1, 2, tts.sample_rate, 0, "NONE", "not compressed"))
        silence = b"\0" * (2 * round(tts.sample_rate * (pause_ms or 0) / 1000))
        for index, sentence in enumerate(sentences):
            check_cancel(cancel_event)
            audio = tts.generate(sentence, voice)
            check_cancel(cancel_event)
            if not len(audio.samples):
                raise ValueError("Kokoro produced no audio")
            if index:
                wav.writeframes(silence)
            wav.writeframes((np.clip(audio.samples, -1, 1) * 32767).astype("<i2").tobytes())


def main():
    model_path, request_path, *outputs = sys.argv[1:]
    if request_path == "--serve":
        serve(load_model, synthesize, model_path)
    else:
        synthesize(load_model(model_path), request_path, outputs[0])


if __name__ == "__main__":
    main()
