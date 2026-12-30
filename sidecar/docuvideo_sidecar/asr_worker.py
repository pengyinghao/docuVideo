"""Isolated faster-whisper process so cancellation releases native model memory."""
import json
import sys


def main():
    from faster_whisper import WhisperModel

    model, audio, *options = sys.argv[1:]
    model = WhisperModel(model, device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = model.transcribe(
        audio, language="zh", word_timestamps=True,
        # The finalized subtitle supplies its own context. Carrying ASR text
        # forward can amplify repeated or invented phrases in later windows.
        condition_on_previous_text="--reset-context" not in options,
        initial_prompt="以下是简体中文的普通话解说。",
    )
    print(json.dumps([{"start": segment.start, "end": segment.end, "text": segment.text,
                       "averageLogProbability": segment.avg_logprob,
                       "words": [{"start": w.start, "end": w.end, "text": w.word,
                                  "probability": w.probability} for w in segment.words or []]}
                      for segment in segments], ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
