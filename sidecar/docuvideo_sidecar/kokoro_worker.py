"""Isolate native Kokoro inference so task cancellation releases its resources."""
import json
import re
import sys
import wave
from pathlib import Path


def main():
    import numpy as np
    import sherpa_onnx as sherpa

    model_path, request_path, output = map(Path, sys.argv[1:])
    request = json.loads(request_path.read_text(encoding="utf-8"))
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
    tts = sherpa.OfflineTts(config)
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
            audio = tts.generate(sentence, voice)
            if not len(audio.samples):
                raise ValueError("Kokoro produced no audio")
            if index:
                wav.writeframes(silence)
            wav.writeframes((np.clip(audio.samples, -1, 1) * 32767).astype("<i2").tobytes())


if __name__ == "__main__":
    main()
