"""Isolated faster-whisper runtime with one-shot and reusable modes."""
import json
import sys

from .model_worker import serve
from .runner import check_cancel


def load_model(path):
    from faster_whisper import WhisperModel

    return WhisperModel(path, device="cpu", compute_type="int8", local_files_only=True)


def transcribe(model, audio, reset_context, *, cancel_event=None):
    segments, _ = model.transcribe(
        audio, language="zh", word_timestamps=True,
        # Carrying ASR text forward can amplify repetition in later windows.
        condition_on_previous_text=not reset_context,
        initial_prompt="以下是简体中文的普通话解说。",
    )
    result = []
    for segment in segments:
        check_cancel(cancel_event)
        result.append({"start": segment.start, "end": segment.end, "text": segment.text,
                       "averageLogProbability": segment.avg_logprob,
                       "words": [{"start": w.start, "end": w.end, "text": w.word,
                                  "probability": w.probability} for w in segment.words or []]})
    return result


def main():
    model, audio, *options = sys.argv[1:]
    if audio == "--serve":
        serve(load_model, transcribe, model)
    else:
        result = transcribe(load_model(model), audio, "--reset-context" in options)
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
